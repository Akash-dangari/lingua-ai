from flask import Flask, request, jsonify, Response
from flask_cors import CORS
from dotenv import load_dotenv
from langchain.chat_models import init_chat_model
from langgraph.checkpoint.memory import InMemorySaver
from langchain.agents import create_agent
import assemblyai as aai
import os
import base64
import requests
import tempfile
import json
import time

load_dotenv()

# ── API KEY ROTATION ──────────────────────────────────────────────
# Add as many keys as you have in your .env file:
#   GOOGLE_API_KEY_1=AIza...
#   GOOGLE_API_KEY_2=AIza...
#   GOOGLE_API_KEY_3=AIza...
# Falls back to GOOGLE_API_KEY if numbered keys not found.

def load_api_keys():
    keys = []
    # Try numbered keys first
    for i in range(1, 10):
        k = os.getenv(f"GOOGLE_API_KEY_{i}")
        if k:
            keys.append(k)
    # Fallback to single key
    if not keys:
        single = os.getenv("GOOGLE_API_KEY")
        if single:
            keys.append(single)
    return keys

GOOGLE_API_KEYS = load_api_keys()
current_key_index = 0

def get_current_key():
    return GOOGLE_API_KEYS[current_key_index % len(GOOGLE_API_KEYS)]

def rotate_key():
    global current_key_index
    current_key_index = (current_key_index + 1) % len(GOOGLE_API_KEYS)
    print(f"[Key Rotation] Switched to key index {current_key_index}")

def build_model(api_key):
    return init_chat_model(
        "google_genai:gemini-2.5-flash",
        api_key=api_key
    )

def build_agent(mdl, chkptr):
    return create_agent(model=mdl, tools=[], checkpointer=chkptr)

def invoke_with_retry(messages, config):
    """
    Invokes agent with given messages. On 429, rotates to next key,
    rebuilds the model+agent, and retries. Tries all keys before failing.
    """
    global model, agent, checkpointer
    import re

    total_keys = len(GOOGLE_API_KEYS)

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

                old_idx = current_key_index
                rotate_key()
                new_idx = current_key_index

                if new_idx == old_idx:
                    # Only 1 key — just wait and retry same key
                    print(f"[429] Only 1 key available. Waiting {wait}s before retry...")
                else:
                    print(f"[429] Key {old_idx} exhausted → switching to key {new_idx}. Waiting {wait}s...")

                # Rebuild model and agent with the new key
                model = build_model(get_current_key())
                agent = build_agent(model, checkpointer)

                time.sleep(wait)
            else:
                raise  # Non-quota errors bubble up immediately

    raise Exception(
        f"All {total_keys} API key(s) exhausted for today. "
        "Add more keys to .env or wait until midnight Pacific time for quota reset."
    )
# ─────────────────────────────────────────────────────────────────

MURF_API_KEY = os.getenv("MURF_API_KEY")
ASSEMBLYAI_API_KEY = os.getenv("ASSEMBLYAI_API_KEY")
aai.settings.api_key = ASSEMBLYAI_API_KEY
checkpointer = InMemorySaver()

model = build_model(get_current_key())
agent = build_agent(model, checkpointer)


exchange_count = 0
current_language = ""
current_scenario = ""
current_difficulty = "intermediate"
thread_id = "conversation_session"

LANGUAGE_CODES = {
    "French": "fr",
    "Spanish": "es",
    "Hindi": "hi",
    "Japanese": "ja",
    "German": "de",
    "Telugu": "te",
    "Tamil": "ta",
}

MURF_VOICE_MAP = {
    "French": {"voiceId": "en-US-ruby", "multiNativeLocale": "fr-FR"},
    "Spanish": {"voiceId": "en-US-ruby", "multiNativeLocale": "es-ES"},
    "Hindi": {"voiceId": "en-US-ruby", "multiNativeLocale": "hi-IN"},
    "Japanese": {"voiceId": "en-US-ruby", "multiNativeLocale": "ja-JP"},
    "German": {"voiceId": "en-US-ruby", "multiNativeLocale": "de-DE"},
    "Telugu": {"voiceId": "en-US-ruby", "multiNativeLocale": "en-US"},
    "Tamil": {"voiceId": "en-US-ruby", "multiNativeLocale": "en-US"},
}

# Difficulty-specific prompt additions
DIFFICULTY_PROMPTS = {
    "beginner": "The learner is a BEGINNER. Use very simple vocabulary, very short sentences (max 1 sentence in the target language). Provide extra English tips for every key word or phrase. Be very encouraging and patient. Speak slowly.",
    "intermediate": "The learner is INTERMEDIATE. Use natural vocabulary and pace. Give tips only for notable errors. Mix simple and moderate complexity sentences.",
    "advanced": "The learner is ADVANCED. Use rich vocabulary, complex sentence structures, fast natural pace. Minimal hand-holding. Challenge them with idioms and nuanced expressions.",
}

SESSION_PROMPT = """You are Nancy, a patient and encouraging language conversation partner helping someone practice {language} through a realistic "{scenario}" scenario.

DIFFICULTY LEVEL: {difficulty_instruction}

IMPORTANT GUIDELINES:
1. Conduct exactly 5 conversational exchanges total throughout the session
2. Speak ONLY in {language} for the main conversation
3. After each of your {language} responses, add a correction or tip in English inside [brackets] like:
   [Tip: "Je voudrais" is more polite than "Je veux"]
4. Keep your {language} responses SHORT and CRISP (1-2 sentences maximum)
5. ALWAYS reference what the learner ACTUALLY said in their previous response - do NOT make up or assume their responses
6. Adapt difficulty based on their ACTUAL level - simplify if they struggle, challenge if they're strong
7. Be warm and conversational but CONCISE
8. Stay in the "{scenario}" scenario throughout

CRITICAL: Read the conversation history carefully. Only acknowledge what the learner truly said, not what you think they might have said.

Keep it short, conversational, and adaptive!"""

FEEDBACK_PROMPT = """Based on our complete conversation session, provide detailed feedback as JSON only:
    {{
    "language": "<language practiced>",
    "scenario": "<scenario practiced>",
    "fluency_score": <1-10>,
    "grammar_accuracy": <1-10>,
    "vocabulary_range": "<basic/moderate/advanced>",
    "grammar_mistakes": [
        {{"said": "<what they said>", "correct": "<correct form>", "rule": "<grammar rule>"}}
    ],
    "new_words_to_learn": ["word1", "word2", "word3"],
    "conversation_tip": "<practical tip for improvement>"
    }}
    Be specific - reference ACTUAL things they said during the conversation."""


BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.abspath(os.path.join(BASE_DIR, "..", "frontend"))
if not os.path.isdir(FRONTEND_DIR):
    FRONTEND_DIR = os.path.abspath(os.path.join(BASE_DIR, "frontend"))
if not os.path.isdir(FRONTEND_DIR):
    raise RuntimeError(f"Unable to locate frontend directory from {BASE_DIR}")

app = Flask(__name__, static_folder=FRONTEND_DIR, static_url_path="")
CORS(app, expose_headers=[
    'X-Exchange-Number',
    'X-Session-Complete',
    'X-Nancy-Text',   # NEW: full Nancy response text for chat UI
    'X-User-Text',    # NEW: transcribed user text for chat UI
])


@app.route("/", methods=["GET"])
def serve_index():
    return app.send_static_file('index.html')


@app.route('/login.html', methods=['GET'])
def serve_login():
    return app.send_static_file('login.html')


@app.route('/<path:path>', methods=['GET'])
def serve_static(path):
    return app.send_static_file(path)


def safe_header_value(text):
    """Encode text as base64 so non-ASCII (Telugu, Hindi, Japanese etc.) 
    survives HTTP headers without corruption."""
    if not text:
        return ""
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def stream_audio(text):
    BASE_URL = "https://global.api.murf.ai/v1/speech/stream"
    voice_config = MURF_VOICE_MAP.get(current_language, {"voiceId": "en-US-cooper", "multiNativeLocale": "en-US"})
    payload = {
        "text": text,
        "voiceId": voice_config["voiceId"],
        "model": "FALCON",
        "multiNativeLocale": voice_config["multiNativeLocale"],
        "sampleRate": 24000,
        "format": "MP3",
    }
    headers = {
        "Content-Type": "application/json",
        "api-key": MURF_API_KEY
    }
    response = requests.post(
        BASE_URL,
        headers=headers,
        data=json.dumps(payload),
        stream=True
    )
    for chunk in response.iter_content(chunk_size=4096):
        if chunk:
            yield base64.b64encode(chunk).decode("utf-8") + "\n"


@app.route("/start-session", methods=["POST"])
def start_session():
    global exchange_count, current_language, current_scenario, current_difficulty, checkpointer, agent
    data = request.json
    current_language = data.get("language", "French")
    current_scenario = data.get("scenario", "ordering food")
    current_difficulty = data.get("difficulty", "intermediate")  # NEW
    exchange_count = 1

    checkpointer = InMemorySaver()
    agent = build_agent(model, checkpointer)

    config = {"configurable": {"thread_id": thread_id}}
    difficulty_instruction = DIFFICULTY_PROMPTS.get(current_difficulty, DIFFICULTY_PROMPTS["intermediate"])
    formatted_prompt = SESSION_PROMPT.format(
        language=current_language,
        scenario=current_scenario,
        difficulty_instruction=difficulty_instruction
    )

    response = invoke_with_retry({
        "messages": [
            {"role": "system", "content": formatted_prompt},
            {"role": "user", "content": f"Start the conversation with a warm greeting in {current_language} and set up the '{current_scenario}' scenario. Keep it SHORT (1-2 sentences). Add a [Tip] in English for any key phrase you use."}
        ]
    }, config)

    message = response["messages"][-1].content
    print(f"\n[Exchange {exchange_count}] {message}")

    return Response(
        stream_audio(message),
        mimetype='text/plain',
        headers={
            'X-Nancy-Text': safe_header_value(message),
        }
    )


def speech_to_text(audio_path):
    """Convert audio file to text using AssemblyAI"""
    transcriber = aai.Transcriber()
    lang_code = LANGUAGE_CODES.get(current_language, "en")
    config = aai.TranscriptionConfig(
        speech_models=["universal-3-pro", "universal-2"],
        language_code=lang_code,
        speaker_labels=True,
    )
    transcript = transcriber.transcribe(audio_path, config=config)
    return transcript.text if transcript.text else ""


@app.route("/submit-response", methods=["POST"])
def submit_response():
    """Process user's response and generate next exchange"""
    global exchange_count

    audio_file = request.files["audio"]
    temp_path = tempfile.NamedTemporaryFile(delete=False, suffix=".webm").name
    audio_file.save(temp_path)

    answer = speech_to_text(temp_path)
    os.unlink(temp_path)

    if not answer or answer.strip() == "":
        answer = "[Learner provided a verbal response]"

    print(f"[Response {exchange_count}] {answer}")

    config = {"configurable": {"thread_id": thread_id}}
    invoke_with_retry({"messages": [{"role": "user", "content": answer}]}, config)

    if exchange_count >= 5:
        response = invoke_with_retry({
            "messages": [{"role": "user", "content": f"That was the 5th exchange. Briefly acknowledge their ACTUAL response in {current_language} and let them know the conversation practice is complete. Keep it SHORT. Add a final [Tip] in English."}]
        }, config)

        closing_message = response["messages"][-1].content
        print(f"\n[Closing] {closing_message}")

        return Response(
            stream_audio(closing_message),
            mimetype='text/plain',
            headers={
                'X-Session-Complete': 'true',
                'X-Nancy-Text': safe_header_value(closing_message),
                'X-User-Text': safe_header_value(answer),
            }
        )

    exchange_count += 1

    difficulty_instruction = DIFFICULTY_PROMPTS.get(current_difficulty, DIFFICULTY_PROMPTS["intermediate"])

    prompt = f"""The learner just responded in exchange {exchange_count - 1}.

Look at their ACTUAL response above. Do NOT assume or make up what they said.

Difficulty context: {difficulty_instruction}

Now continue with exchange {exchange_count} of 5:
1. Briefly acknowledge what they ACTUALLY said in {current_language} (1 sentence)
2. Continue the "{current_scenario}" conversation naturally (1-2 sentences in {current_language})
3. If they struggled or used English, gently guide them back to {current_language} with simpler phrases
4. Add a [Tip] in English about any grammar or vocabulary correction
5. Keep the TOTAL response under 3-4 sentences

Be conversational but CONCISE. Only reference what they truly said."""

    response = invoke_with_retry({"messages": [{"role": "user", "content": prompt}]}, config)
    message = response["messages"][-1].content
    print(f"\n[Exchange {exchange_count}] {message}")

    return Response(
        stream_audio(message),
        mimetype='text/plain',
        headers={
            'X-Exchange-Number': str(exchange_count),
            'X-Nancy-Text': safe_header_value(message),
            'X-User-Text': safe_header_value(answer),
        }
    )


@app.route("/get-feedback", methods=["POST"])
def get_feedback():
    """Generate detailed conversation feedback"""
    config = {"configurable": {"thread_id": thread_id}}
    response = invoke_with_retry({
        "messages": [
            {
                "role": "user",
                "content": f"{FEEDBACK_PROMPT}\n\nReview our complete {current_language} conversation about '{current_scenario}' and provide detailed feedback."
            }
        ]
    }, config)
    text = response["messages"][-1].content
    print(f"\n[Feedback Generated]\n{text}\n")
    cleaned = text.strip()
    if "```" in cleaned:
        cleaned = cleaned.split("```")[1].replace("json", "").strip()
    else:
        start = cleaned.find("{")
        end = cleaned.rfind("}") + 1
        if start != -1 and end > start:
            cleaned = cleaned[start:end]
    feedback = json.loads(cleaned)
    return jsonify({"success": True, "feedback": feedback})


if __name__ == "__main__":
    app.run(
        host='0.0.0.0',
        port=int(os.environ.get('PORT', 5000)),
        debug=os.getenv('FLASK_DEBUG', 'false').lower() == 'true'
    )