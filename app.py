import os
import re
import time
import uuid
import tempfile
import gradio as gr
from backend import app as backend_app

LANGUAGES = [
    "French",
    "Spanish",
    "Hindi",
    "Japanese",
    "German",
    "Telugu",
    "Tamil",
]

SCENARIOS = [
    "ordering food at a restaurant",
    "asking for directions",
    "job interview",
    "shopping at a market",
    "checking into a hotel",
    "visiting a doctor",
]

DIFFICULTIES = ["beginner", "intermediate", "advanced"]


def invoke_with_retry(messages, config, agent, checkpointer):
    total_keys = len(backend_app.GOOGLE_API_KEYS)
    if total_keys == 0:
        raise RuntimeError(
            "No Google API keys found. Please add GOOGLE_API_KEY or GOOGLE_API_KEY_1 in your environment."
        )

    for attempt in range(total_keys):
        try:
            return agent.invoke(messages, config=config)
        except Exception as e:
            err = str(e)
            if "429" in err or "RESOURCE_EXHAUSTED" in err:
                wait = 5
                match = re.search(r'retry in (\d+)', err, re.IGNORECASE)
                if match:
                    wait = min(int(match.group(1)), 15)

                old_idx = backend_app.current_key_index
                backend_app.rotate_key()
                new_idx = backend_app.current_key_index

                if new_idx == old_idx:
                    print(f"[429] Only 1 key available. Waiting {wait}s before retry...")
                else:
                    print(f"[429] Key {old_idx} exhausted → switching to key {new_idx}. Waiting {wait}s...")

                model = backend_app.build_model(backend_app.get_current_key())
                agent = backend_app.build_agent(model, checkpointer)

                time.sleep(wait)
            else:
                raise

    raise RuntimeError(
        f"All {total_keys} API key(s) exhausted for today. "
        "Add more keys to your environment or wait for quota reset."
    )


def build_session(language, scenario, difficulty):
    thread_id = f"conversation_{uuid.uuid4().hex}"
    checkpointer = backend_app.InMemorySaver()
    agent = backend_app.build_agent(backend_app.model, checkpointer)
    config = {"configurable": {"thread_id": thread_id}}

    difficulty_instruction = backend_app.DIFFICULTY_PROMPTS.get(
        difficulty, backend_app.DIFFICULTY_PROMPTS["intermediate"]
    )

    formatted_prompt = backend_app.SESSION_PROMPT.format(
        language=language,
        scenario=scenario,
        difficulty_instruction=difficulty_instruction,
    )

    prompt_messages = [
        {"role": "system", "content": formatted_prompt},
        {
            "role": "user",
            "content": (
                f"Start the conversation with a warm greeting in {language} and set up the "
                f"'{scenario}' scenario. Keep it SHORT (1-2 sentences). Add a [Tip] in English for any key phrase you use."
            ),
        },
    ]

    response = invoke_with_retry(prompt_messages, config, agent, checkpointer)
    message = response["messages"][-1].content

    chat = [("Nancy", message)]
    state = {
        "thread_id": thread_id,
        "exchange_count": 1,
        "language": language,
        "scenario": scenario,
        "difficulty": difficulty,
        "active": True,
        "agent": agent,
        "checkpointer": checkpointer,
    }

    return chat, state, "Session started — record your first response below."


def transcribe_audio(audio_input):
    if audio_input is None:
        return None

    if isinstance(audio_input, str) and os.path.exists(audio_input):
        return audio_input

    if isinstance(audio_input, tuple) and len(audio_input) == 2:
        sample_rate, data = audio_input
        temp_file = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
        import soundfile as sf
        sf.write(temp_file.name, data, sample_rate)
        return temp_file.name

    raise ValueError("Unsupported audio input type. Please record using the microphone or upload a WAV file.")


def submit_response(audio, chat_history, state):
    if not state or not state.get("active"):
        return chat_history or [], state, "Please start a session first."

    if not audio:
        return chat_history or [], state, "Please record or upload an audio response."

    backend_app.current_language = state["language"]
    backend_app.current_scenario = state["scenario"]
    backend_app.current_difficulty = state["difficulty"]

    audio_path = transcribe_audio(audio)
    try:
        answer = backend_app.speech_to_text(audio_path)
    finally:
        if os.path.exists(audio_path) and audio_path.startswith(tempfile.gettempdir()):
            os.unlink(audio_path)

    if not answer or not answer.strip():
        answer = "[Learner provided a verbal response]"

    chat_history = chat_history or []
    chat_history.append(("You", answer))

    config = {"configurable": {"thread_id": state["thread_id"]}}
    invoke_with_retry(
        {"messages": [{"role": "user", "content": answer}]},
        config,
        state["agent"],
        state["checkpointer"],
    )

    if state["exchange_count"] >= 5:
        response = invoke_with_retry(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": (
                            f"That was the 5th exchange. Briefly acknowledge their ACTUAL response in {state['language']} "
                            "and let them know the conversation practice is complete. Keep it SHORT. Add a final [Tip] in English."
                        ),
                    }
                ]
            },
            config,
            state["agent"],
            state["checkpointer"],
        )
        nancy_text = response["messages"][-1].content
        chat_history.append(("Nancy", nancy_text))
        state["active"] = False
        return chat_history, state, "Session complete! Start a new session to practice again."

    state["exchange_count"] += 1
    difficulty_instruction = backend_app.DIFFICULTY_PROMPTS.get(
        state["difficulty"], backend_app.DIFFICULTY_PROMPTS["intermediate"]
    )

    language = state["language"]
    scenario = state["scenario"]
    prompt = (
        f"The learner just responded in exchange {state['exchange_count'] - 1}.\n\n"
        "Look at their ACTUAL response above. Do NOT assume or make up what they said.\n\n"
        f"Difficulty context: {difficulty_instruction}\n\n"
        f"Now continue with exchange {state['exchange_count']} of 5:\n"
        f"1. Briefly acknowledge what they ACTUALLY said in {language} (1 sentence)\n"
        f"2. Continue the \"{scenario}\" conversation naturally (1-2 sentences in {language})\n"
        f"3. If they struggled or used English, gently guide them back to {language} with simpler phrases\n"
        "4. Add a [Tip] in English about any grammar or vocabulary correction\n"
        "5. Keep the TOTAL response under 3-4 sentences\n\n"
        "Be conversational but CONCISE. Only reference what they truly said."
    )

    response = invoke_with_retry(
        {"messages": [{"role": "user", "content": prompt}]},
        config,
        state["agent"],
        state["checkpointer"],
    )

    nancy_text = response["messages"][-1].content
    chat_history.append(("Nancy", nancy_text))

    return chat_history, state, f"Exchange {state['exchange_count']} complete. Record your next response."


def reset_state():
    return [], {
        "thread_id": None,
        "exchange_count": 0,
        "language": None,
        "scenario": None,
        "difficulty": None,
        "active": False,
        "agent": None,
        "checkpointer": None,
    }, ""

with gr.Blocks(title="LinguaAI Language Coach") as demo:
    gr.Markdown("# LinguaAI — Gradio Language Coach")
    gr.Markdown(
        "Choose a language, scenario, and difficulty, then record your voice reply. "
        "Nancy will respond in the target language and guide your next exchange."
    )

    with gr.Row():
        language = gr.Dropdown(LANGUAGES, value=LANGUAGES[0], label="Language")
        scenario = gr.Dropdown(SCENARIOS, value=SCENARIOS[0], label="Scenario")
        difficulty = gr.Dropdown(DIFFICULTIES, value=DIFFICULTIES[1], label="Difficulty")
        start_btn = gr.Button("Start Session")

    chatbot = gr.Chatbot(label="Conversation")
    status = gr.Textbox(label="Status", interactive=False, value="Start a session to begin.")
    audio_input = gr.Audio(source="microphone", type="filepath", label="Record your response")
    submit_btn = gr.Button("Submit Response")
    state = gr.State({
        "thread_id": None,
        "exchange_count": 0,
        "language": None,
        "scenario": None,
        "difficulty": None,
        "active": False,
        "agent": None,
        "checkpointer": None,
    })

    start_btn.click(
        build_session,
        inputs=[language, scenario, difficulty],
        outputs=[chatbot, state, status],
    )

    submit_btn.click(
        submit_response,
        inputs=[audio_input, chatbot, state],
        outputs=[chatbot, state, status],
    )

if __name__ == "__main__":
    demo.launch()
