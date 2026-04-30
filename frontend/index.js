// ========== AUTH GUARD ==========
(function() {
    const user = JSON.parse(localStorage.getItem('lingua_current_user') || 'null');
    if (!user) {
        window.location.href = 'login.html';
        return;
    }
    // Show user in navbar
    window.addEventListener('DOMContentLoaded', () => {
        const greeting = document.getElementById('userGreeting');
        const nameEl = document.getElementById('userNameDisplay');
        const logoutBtn = document.getElementById('logoutBtn');
        const navTagline = document.getElementById('navTagline');
        if (greeting) { greeting.style.display = 'flex'; }
        if (nameEl) { nameEl.textContent = user.name || user.email.split('@')[0]; }
        if (logoutBtn) { logoutBtn.style.display = 'flex'; }
        if (navTagline) { navTagline.style.display = 'none'; }
    });
})();

function logoutUser() {
    localStorage.removeItem('lingua_current_user');
    window.location.href = 'login.html';
}

// ========== GLOBAL STATE ==========
let mediaRecorder = null;
let recordingChunks = [];
let recordedBlob = null;
let currentLanguage = null;
let currentScenario = null;
let currentDifficulty = "intermediate"; // NEW: difficulty level
let isSpeaking = false;
let currentAudio = null;
let selectedLanguage = null;
let selectedScenario = null;
let selectedDifficulty = null; // NEW

// NEW: last audio blob for replay
let lastAudioBlob = null;

// NEW: chat history array
let chatMessages = []; // { role: 'nancy' | 'user', text: string, tip: string|null }

// ========== BASE64 HEADER DECODER ==========
/**
 * Backend sends non-ASCII text (Telugu, Hindi etc.) as base64 in headers.
 * This decodes it back to the original Unicode string.
 */
function decodeBase64Header(val) {
    if (!val) return "";
    try {
        return decodeURIComponent(
            atob(val).split("").map(c =>
                "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2)
            ).join("")
        );
    } catch (e) {
        // Fallback: return as-is if not valid base64
        return val;
    }
}

// ========== DOM ELEMENTS ==========
const welcomeState = document.getElementById("welcomeState");
const sessionState = document.getElementById("sessionState");
const languageSelect = document.getElementById("languageSelect");
const scenarioSelect = document.getElementById("scenarioSelect");
const beginSessionBtn = document.getElementById("beginSessionBtn");
const scenarioSection = document.getElementById("scenarioSection");
const langCards = document.querySelectorAll(".lang-card");
const scenarioOptions = document.querySelectorAll(".scenario-option");
const difficultyCards = document.querySelectorAll(".difficulty-card"); // NEW
const languageBadge = document.getElementById("languageBadge");
const scenarioBadge = document.getElementById("scenarioBadge");
const difficultyBadge = document.getElementById("difficultyBadge"); // NEW
const exchangeNum = document.getElementById("exchangeNum");
const speakingBubble = document.getElementById("speakingBubble");
const startSessionBtn = document.getElementById("startSessionBtn");
const recordBtn = document.getElementById("recordBtn");
const micIcon = document.getElementById("micIcon");
const stopIcon = document.getElementById("stopIcon");
const recordingStatus = document.getElementById("recordingStatus");
const submitBtn = document.getElementById("submitBtn");
const endSessionBtn = document.getElementById("endSessionBtn");
const replayBtn = document.getElementById("replayBtn"); // NEW
const feedbackSection = document.getElementById("feedbackSection");
const getFeedbackArea = document.getElementById("getFeedbackArea");
const getFeedbackBtn = document.getElementById("getFeedbackBtn");
const feedbackContent = document.getElementById("feedbackContent");
const feedbackLanguage = document.getElementById("feedbackLanguage");
const feedbackScenario = document.getElementById("feedbackScenario");
const fluencyCircle = document.getElementById("fluencyCircle");
const fluencyValue = document.getElementById("fluencyValue");
const grammarCircle = document.getElementById("grammarCircle");
const grammarValue = document.getElementById("grammarValue");
const vocabularyText = document.getElementById("vocabularyText");
const mistakesTable = document.getElementById("mistakesTable");
const noMistakesText = document.getElementById("noMistakesText");
const newWordsArea = document.getElementById("newWordsArea");
const conversationTipText = document.getElementById("conversationTipText");
const newSessionBtn = document.getElementById("newSessionBtn");

// NEW: Chat & Subtitle DOM
const chatHistory = document.getElementById("chatHistory");
const chatEmpty = document.getElementById("chatEmpty");
const chatCount = document.getElementById("chatCount");
const subtitleBar = document.getElementById("subtitleBar");
const subtitleText = document.getElementById("subtitleText");


// ========== DIFFICULTY HELPERS ==========

const DIFFICULTY_CONFIG = {
    beginner: {
        label: "Beginner",
        badgeClass: "bg-green-50 text-green-700 border-green-200",
        promptAddition: "The learner is a BEGINNER. Use very simple vocabulary, speak slowly, keep sentences very short (max 1 sentence in the target language). Provide extra English tips for every word or phrase. Be very encouraging."
    },
    intermediate: {
        label: "Intermediate",
        badgeClass: "bg-amber-50 text-amber-700 border-amber-200",
        promptAddition: "The learner is INTERMEDIATE. Use natural vocabulary and pace. Give tips only for notable errors. Mix simple and moderate complexity."
    },
    advanced: {
        label: "Advanced",
        badgeClass: "bg-red-50 text-red-700 border-red-200",
        promptAddition: "The learner is ADVANCED. Use rich vocabulary, complex sentence structures, fast natural pace. Minimal hand-holding. Challenge them with idioms and nuanced expressions."
    }
};


// ========== CHAT UI FUNCTIONS ==========

/**
 * Parse Nancy's message to separate main text and [Tip: ...] part
 */
function parseNancyMessage(raw) {
    const tipMatch = raw.match(/\[([^\]]+)\]/);
    let tip = null;
    let mainText = raw;
    if (tipMatch) {
        tip = tipMatch[1];
        mainText = raw.replace(tipMatch[0], "").trim();
    }
    return { mainText, tip };
}

/**
 * Add a message bubble to the chat UI
 * role: 'nancy' | 'user'
 * text: main text
 * tip: optional tip string (for nancy)
 * audioBlob: optional blob for replay (only for nancy messages)
 */
function addChatMessage(role, text, tip = null, audioBlobForReplay = null) {
    // Remove empty state
    if (chatEmpty) chatEmpty.style.display = "none";

    const wrapper = document.createElement("div");

    if (role === "nancy") {
        wrapper.className = "chat-bubble-nancy flex items-start gap-3";
        wrapper.innerHTML = `
            <div class="flex-shrink-0 w-8 h-8 rounded-full overflow-hidden border-2 border-pink-200">
                <img src="https://nkb-backend-ccbp-media-static.s3-ap-south-1.amazonaws.com/ccbp_beta/media/content_loading/uploads/8e08a67a-3e1f-440d-9b2f-7594772ead62_b52a6fed10d6618563b1fdff599ab4e3%20(1).png" 
                     alt="Nancy" class="w-full h-full object-cover">
            </div>
            <div class="flex-1 max-w-xs lg:max-w-sm">
                <div class="bg-white rounded-2xl rounded-tl-none px-4 py-3 shadow-sm border border-gray-100">
                    <p class="text-gray-900 text-sm leading-relaxed">${text}</p>
                    ${tip ? `<div class="tip-text mt-2">${tip}</div>` : ""}
                </div>
                <div class="flex items-center gap-2 mt-1">
                    <span class="text-gray-400 text-xs">Nancy</span>
                    <button class="inline-replay-btn hidden text-xs text-brand-hot hover:underline flex items-center gap-1">
                        <i class="fas fa-redo-alt text-xs"></i> replay
                    </button>
                </div>
            </div>
        `;
    } else {
        wrapper.className = "chat-bubble-user flex items-start gap-3 flex-row-reverse";
        wrapper.innerHTML = `
            <div class="flex-shrink-0 w-8 h-8 rounded-full bg-brand-hot flex items-center justify-center">
                <i class="fas fa-user text-white text-xs"></i>
            </div>
            <div class="flex-1 max-w-xs lg:max-w-sm">
                <div class="bg-brand-hot rounded-2xl rounded-tr-none px-4 py-3">
                    <p class="text-white text-sm leading-relaxed">${text}</p>
                </div>
                <div class="flex justify-end mt-1">
                    <span class="text-gray-400 text-xs">You</span>
                </div>
            </div>
        `;
    }

    chatHistory.appendChild(wrapper);

    // Store message data
    chatMessages.push({ role, text, tip, audioBlob: audioBlobForReplay });

    // Update count
    const count = chatMessages.length;
    chatCount.textContent = `${count} message${count !== 1 ? "s" : ""}`;

    // Scroll to bottom
    chatHistory.scrollTop = chatHistory.scrollHeight;

}

function updateChatCount() {
    const count = chatMessages.length;
    chatCount.textContent = `${count} message${count !== 1 ? "s" : ""}`;
}

/**
 * Add a user bubble with animated dots while waiting for transcription
 * Returns the wrapper element so it can be updated later
 */
function addUserBubblePlaceholder() {
    if (chatEmpty) chatEmpty.style.display = "none";

    const wrapper = document.createElement("div");
    wrapper.className = "chat-bubble-user flex items-start gap-3 flex-row-reverse";
    wrapper.innerHTML = `
        <div class="flex-shrink-0 w-8 h-8 rounded-full bg-brand-hot flex items-center justify-center">
            <i class="fas fa-user text-white text-xs"></i>
        </div>
        <div class="flex-1 max-w-xs lg:max-w-sm">
            <div class="bg-brand-hot rounded-2xl rounded-tr-none px-4 py-3">
                <p class="user-bubble-text text-white text-sm leading-relaxed flex items-center gap-1">
                    <span class="inline-block w-1.5 h-1.5 bg-white rounded-full animate-bounce" style="animation-delay:0s"></span>
                    <span class="inline-block w-1.5 h-1.5 bg-white rounded-full animate-bounce" style="animation-delay:0.15s"></span>
                    <span class="inline-block w-1.5 h-1.5 bg-white rounded-full animate-bounce" style="animation-delay:0.3s"></span>
                </p>
            </div>
            <div class="flex justify-end mt-1">
                <span class="text-gray-400 text-xs">You</span>
            </div>
        </div>
    `;
    chatHistory.appendChild(wrapper);
    // Push placeholder into chatMessages
    chatMessages.push({ role: "user", text: "...", tip: null, audioBlob: null });
    const count = chatMessages.length;
    chatCount.textContent = `${count} message${count !== 1 ? "s" : ""}`;
    chatHistory.scrollTop = chatHistory.scrollHeight;
    return wrapper;
}

/**
 * Replace the placeholder dots with the real transcribed text
 */
function updateUserBubble(wrapper, text) {
    const textEl = wrapper.querySelector(".user-bubble-text");
    if (textEl) textEl.textContent = text;
    // Update stored message too
    const userMsgIdx = chatMessages.map(m => m.role).lastIndexOf("user");
    if (userMsgIdx !== -1) chatMessages[userMsgIdx].text = text;
}


// ========== SUBTITLE FUNCTIONS ==========

/**
 * Show subtitle bar with text
 */
function showSubtitle(text) {
    if (!text) return;
    const clean = text.replace(/\[[^\]]+\]/g, "").trim();
    subtitleText.textContent = clean;
    subtitleBar.classList.remove("hidden");
    // Scroll chat to top so subtitle is visible
    chatHistory.scrollTop = 0;
}

function hideSubtitle() {
    subtitleBar.classList.add("hidden");
    subtitleText.textContent = "";
}


// ========== REPLAY FUNCTIONS ==========

/**
 * Replay a given audio blob — creates a fresh URL each time so it always works
 */
function replayAudioBlob(blob) {
    if (!blob) return;
    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.play().catch(() => {});
    audio.onended = () => URL.revokeObjectURL(url);
    audio.onerror = () => URL.revokeObjectURL(url);
}

/**
 * Enable replay button with current last audio blob
 */
function enableReplayBtn() {
    if (lastAudioBlob) {
        replayBtn.classList.remove("hidden");
        replayBtn.disabled = false;
    }
}

function disableReplayBtn() {
    replayBtn.disabled = true;
}


// ========== PROGRESS DOTS ==========

function updateProgressDots(exchangeNumber) {
    const dots = document.querySelectorAll(".progress-dot");
    dots.forEach((dot, i) => {
        dot.classList.remove("bg-brand-hot", "bg-pink-300", "bg-gray-200");
        if (i < exchangeNumber - 1) {
            dot.classList.add("bg-brand-hot");
        } else if (i === exchangeNumber - 1) {
            dot.classList.add("bg-pink-300");
        } else {
            dot.classList.add("bg-gray-200");
        }
    });
}


// ========== UI STATE FUNCTIONS ==========

function showSessionPanel(language, scenario, difficulty) {
    currentLanguage = language;
    currentScenario = scenario;
    currentDifficulty = difficulty || "intermediate";

    welcomeState.classList.add("hidden");
    sessionState.classList.remove("hidden");
    feedbackSection.classList.add("hidden");

    languageBadge.textContent = language;
    scenarioBadge.textContent = scenario;

    // Set difficulty badge
    const cfg = DIFFICULTY_CONFIG[currentDifficulty];
    difficultyBadge.textContent = cfg.label;
    difficultyBadge.className = `px-4 py-2 rounded-full text-sm font-medium border ${cfg.badgeClass}`;

    exchangeNum.textContent = "1";
    updateProgressDots(1);

    // Reset chat
    chatMessages = [];
    chatHistory.innerHTML = "";
    if (chatEmpty) {
        chatHistory.appendChild(chatEmpty);
        chatEmpty.style.display = "";
    }
    chatCount.textContent = "0 messages";

    // Reset subtitle
    hideSubtitle();

    // Reset audio
    lastAudioBlob = null;

    speakingBubble.classList.add("hidden");
    startSessionBtn.classList.remove("hidden");
    recordBtn.classList.add("hidden");
    recordBtn.disabled = true;
    submitBtn.disabled = true;
    submitBtn.classList.add("hidden");
    replayBtn.classList.add("hidden");
    replayBtn.disabled = true;
    endSessionBtn.disabled = true;
    recordingStatus.textContent = "Click Start Conversation to begin";
}

function updateExchangeNumber(number) {
    exchangeNum.textContent = number;
    updateProgressDots(parseInt(number));
}

function enableRecording() {
    recordBtn.disabled = false;
    endSessionBtn.disabled = false;
    recordingStatus.textContent = "Click mic to record your response";
    enableReplayBtn();
}

function disableRecording() {
    recordBtn.disabled = true;
    submitBtn.disabled = true;
    submitBtn.classList.add("hidden");
    disableReplayBtn();
}

function showFeedbackSection() {
    feedbackSection.classList.remove("hidden");
    getFeedbackArea.classList.remove("hidden");
    feedbackContent.classList.add("hidden");
    endSessionBtn.disabled = true;
    disableRecording();
    recordBtn.classList.add("hidden");
    replayBtn.classList.add("hidden");
    recordingStatus.textContent = "Conversation ended";
    hideSubtitle();
    speakingBubble.classList.add("hidden");
}

function displayFeedback(data) {
    feedbackLanguage.textContent = data.language || currentLanguage;
    feedbackScenario.textContent = data.scenario || currentScenario;

    fluencyValue.textContent = data.fluency_score || 0;
    const fluencyOffset = 251.2 - ((data.fluency_score || 0) / 10) * 251.2;
    fluencyCircle.style.strokeDashoffset = fluencyOffset;

    grammarValue.textContent = data.grammar_accuracy || 0;
    const grammarOffset = 251.2 - ((data.grammar_accuracy || 0) / 10) * 251.2;
    grammarCircle.style.strokeDashoffset = grammarOffset;

    vocabularyText.textContent = data.vocabulary_range || "Not assessed";

    mistakesTable.innerHTML = "";
    if (data.grammar_mistakes && data.grammar_mistakes.length > 0) {
        noMistakesText.classList.add("hidden");
        data.grammar_mistakes.forEach((mistake) => {
            const row = document.createElement("tr");
            row.className = "border-b border-gray-100";
            row.innerHTML = `
                <td class="py-3 pr-4 text-red-500">${mistake.said}</td>
                <td class="py-3 pr-4 text-green-600">${mistake.correct}</td>
                <td class="py-3 text-gray-500">${mistake.rule}</td>
            `;
            mistakesTable.appendChild(row);
        });
    } else {
        noMistakesText.classList.remove("hidden");
    }

    newWordsArea.innerHTML = "";
    if (data.new_words_to_learn && data.new_words_to_learn.length > 0) {
        data.new_words_to_learn.forEach((word) => {
            const tag = document.createElement("span");
            tag.className = "bg-white text-gray-800 px-4 py-2 rounded-lg text-sm font-medium border border-pink-200 shadow-sm";
            tag.textContent = word;
            newWordsArea.appendChild(tag);
        });
    }

    conversationTipText.textContent = data.conversation_tip || "No tips available";

    getFeedbackArea.classList.add("hidden");
    feedbackContent.classList.remove("hidden");
}

function resetToWelcome() {
    currentLanguage = null;
    currentScenario = null;
    currentDifficulty = "intermediate";
    selectedLanguage = null;
    selectedScenario = null;
    selectedDifficulty = null;
    isSpeaking = false;
    mediaRecorder = null;
    recordingChunks = [];
    recordedBlob = null;
    lastAudioBlob = null;
    chatMessages = [];

    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }

    langCards.forEach((c) => c.classList.remove("selected"));
    scenarioOptions.forEach((c) => c.classList.remove("selected"));
    difficultyCards.forEach((c) => c.classList.remove("selected"));
    scenarioSection.classList.add("hidden");
    beginSessionBtn.disabled = true;

    welcomeState.classList.remove("hidden");
    sessionState.classList.add("hidden");

    recordBtn.classList.remove("bg-red-500", "text-white", "recording-active");
    recordBtn.classList.add("bg-gray-100", "text-gray-400");
    micIcon.classList.remove("hidden");
    stopIcon.classList.add("hidden");
    submitBtn.classList.add("hidden");
    replayBtn.classList.add("hidden");

    speakingBubble.classList.add("hidden");
    hideSubtitle();

    fluencyCircle.style.strokeDashoffset = 251.2;
    grammarCircle.style.strokeDashoffset = 251.2;
    getFeedbackBtn.textContent = "Get Feedback";
    getFeedbackBtn.disabled = false;
}


// ========== AUDIO FUNCTIONS ==========

/**
 * Collects all audio chunks from the stream into a blob,
 * then plays it. Stores blob for replay.
 * Extracts subtitle text and shows in subtitle bar.
 */
function handleAudioStream(response, nancyRawText, onComplete) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let audioChunks = [];

    // Show subtitle immediately with the raw text we already have
    if (nancyRawText) {
        showSubtitle(nancyRawText);
    }

    speakingBubble.classList.remove("hidden");
    isSpeaking = true;
    recordBtn.disabled = true;
    disableReplayBtn();
    recordingStatus.textContent = "Nancy is speaking...";

    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }

    function processChunk({ done, value }) {
        if (done) {
            // Build final audio blob
            const allBytes = [];
            audioChunks.forEach(bytes => bytes.forEach(b => allBytes.push(b)));
            const blob = new Blob([new Uint8Array(allBytes)], { type: "audio/mpeg" });
            // Store blob BEFORE playing so replay always has it
            lastAudioBlob = blob;

            const audioUrl = URL.createObjectURL(blob);
            currentAudio = new Audio(audioUrl);

            currentAudio.onended = () => {
                isSpeaking = false;
                speakingBubble.classList.add("hidden");
                hideSubtitle();
                // Revoke play URL but keep blob alive in lastAudioBlob
                URL.revokeObjectURL(audioUrl);
                currentAudio = null;
                enableRecording();
                if (onComplete) onComplete(blob);
            };

            currentAudio.onerror = () => {
                isSpeaking = false;
                speakingBubble.classList.add("hidden");
                hideSubtitle();
                URL.revokeObjectURL(audioUrl);
                currentAudio = null;
                enableRecording();
                if (onComplete) onComplete(blob);
            };

            currentAudio.play().catch(() => {
                isSpeaking = false;
                speakingBubble.classList.add("hidden");
                hideSubtitle();
                URL.revokeObjectURL(audioUrl);
                currentAudio = null;
                enableRecording();
                if (onComplete) onComplete(blob);
            });
            return;
        }

        const textChunk = decoder.decode(value, { stream: true });
        textChunk.split("\n").forEach((line) => {
            if (line.trim()) {
                try {
                    const binaryString = atob(line);
                    const bytes = new Uint8Array(binaryString.length);
                    for (let i = 0; i < binaryString.length; i++) {
                        bytes[i] = binaryString.charCodeAt(i);
                    }
                    audioChunks.push(bytes);
                } catch (e) {
                    console.error("Base64 decode error:", e);
                }
            }
        });
        reader.read().then(processChunk);
    }

    reader.read().then(processChunk);
}


// ========== RECORDING FUNCTIONS ==========

function startRecording() {
    navigator.mediaDevices.getUserMedia({ audio: true })
        .catch(() => {
            recordingStatus.textContent = "Mic access denied - check permissions";
        })
        .then((stream) => {
            if (!stream) return;
            const options = { mimeType: "audio/webm;codecs=opus" };
            if (!MediaRecorder.isTypeSupported(options.mimeType)) {
                options.mimeType = "audio/webm";
            }

            mediaRecorder = new MediaRecorder(stream, options);
            recordingChunks = [];

            mediaRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) recordingChunks.push(e.data);
            };

            mediaRecorder.onstop = () => {
                recordedBlob = new Blob(recordingChunks, { type: "audio/webm" });
                stream.getTracks().forEach((track) => track.stop());
            };

            mediaRecorder.start();

            recordBtn.classList.remove("bg-gray-100", "text-gray-400");
            recordBtn.classList.add("bg-red-500", "text-white", "recording-active");
            micIcon.classList.add("hidden");
            stopIcon.classList.remove("hidden");
            recordingStatus.textContent = "Recording... Click to stop";
            submitBtn.classList.add("hidden");
            replayBtn.disabled = true;
            endSessionBtn.disabled = true;
        });
}

function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
        mediaRecorder.stop();

        recordBtn.classList.remove("bg-red-500", "text-white", "recording-active");
        recordBtn.classList.add("bg-gray-100", "text-gray-400");
        micIcon.classList.remove("hidden");
        stopIcon.classList.add("hidden");
        recordingStatus.textContent = "Recording complete — submit or re-record";
        submitBtn.classList.remove("hidden");
        submitBtn.disabled = false;
        endSessionBtn.disabled = false;
        enableReplayBtn();
    }
}


// ========== API FUNCTIONS ==========

const startSessionApiUrl = "http://127.0.0.1:5001/start-session";
const submitResponseApiUrl = "http://127.0.0.1:5001/submit-response";
const getFeedbackApiUrl = "http://127.0.0.1:5001/get-feedback";

// We'll get Nancy's text from the X-Nancy-Text header
// NOTE: The backend needs to add this header — see backend update section in README
// As a fallback we extract from chat after the fact.

async function startSession() {
    startSessionBtn.classList.add("hidden");
    recordBtn.classList.remove("hidden");
    recordingStatus.textContent = "Connecting to Nancy...";

    try {
        const response = await fetch(startSessionApiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                language: currentLanguage,
                scenario: currentScenario,
                difficulty: currentDifficulty // NEW: send difficulty to backend
            })
        });

        const contentType = response.headers.get("content-type");
        // Decode base64-encoded header (handles Telugu, Hindi, Japanese etc.)
        const nancyText = decodeBase64Header(response.headers.get("X-Nancy-Text"));

        if (contentType && contentType.includes("text/plain")) {
            // Add Nancy bubble IMMEDIATELY so text shows while audio plays
            const displayText = nancyText || `[Nancy greeted you in ${currentLanguage}]`;
            const { mainText, tip } = parseNancyMessage(displayText);
            const bubbleIdx = chatMessages.length;
            addChatMessage("nancy", mainText, tip, null);

            handleAudioStream(response, nancyText, (blob) => {
                endSessionBtn.disabled = false;
                lastAudioBlob = blob;
                // Patch blob into stored message so inline replay works
                if (chatMessages[bubbleIdx]) chatMessages[bubbleIdx].audioBlob = blob;
                const allNancyBubbles = chatHistory.querySelectorAll(".chat-bubble-nancy");
                if (allNancyBubbles[bubbleIdx]) {
                    const btn = allNancyBubbles[bubbleIdx].querySelector(".inline-replay-btn");
                    if (btn) { btn.onclick = () => replayAudioBlob(blob); }
                }
                enableReplayBtn();
            });
        } else {
            enableRecording();
            endSessionBtn.disabled = false;
        }
    } catch (error) {
        recordingStatus.textContent = "Backend not connected";
        speakingBubble.classList.add("hidden");
        recordBtn.classList.add("hidden");
        startSessionBtn.classList.remove("hidden");
    }
}

async function submitResponse() {
    if (!recordedBlob) return;

    disableRecording();
    recordingStatus.textContent = "Submitting your response...";

    // Add user bubble with a typing indicator — will be replaced with real transcription
    const userBubbleWrapper = addUserBubblePlaceholder();

    const formData = new FormData();
    formData.append("audio", recordedBlob, "response.webm");

    try {
        const response = await fetch(submitResponseApiUrl, {
            method: "POST",
            body: formData
        });

        const contentType = response.headers.get("content-type");
        const isComplete = response.headers.get("X-Session-Complete") === "true";
        const exchangeNumber = response.headers.get("X-Exchange-Number");
        // Decode base64-encoded headers (handles non-ASCII languages)
        const transcribedText = decodeBase64Header(response.headers.get("X-User-Text"));
        const nancyText = decodeBase64Header(response.headers.get("X-Nancy-Text"));

        // Replace placeholder with real transcription
        updateUserBubble(userBubbleWrapper, transcribedText || "🎤 (voice response)");

        if (exchangeNumber) {
            updateExchangeNumber(exchangeNumber);
        }

        if (contentType && contentType.includes("text/plain")) {
            // Add Nancy bubble IMMEDIATELY so text shows while audio plays
            const displayText = nancyText || `[Nancy responded in ${currentLanguage}]`;
            const { mainText, tip } = parseNancyMessage(displayText);
            const bubbleIdx = chatMessages.length;
            addChatMessage("nancy", mainText, tip, null);

            handleAudioStream(response, nancyText, (blob) => {
                recordedBlob = null;
                recordingChunks = [];
                lastAudioBlob = blob;
                // Patch blob into stored message so inline replay works
                if (chatMessages[bubbleIdx]) chatMessages[bubbleIdx].audioBlob = blob;
                const allNancyBubbles = chatHistory.querySelectorAll(".chat-bubble-nancy");
                if (allNancyBubbles[bubbleIdx]) {
                    const btn = allNancyBubbles[bubbleIdx].querySelector(".inline-replay-btn");
                    if (btn) { btn.onclick = () => replayAudioBlob(blob); }
                }
                enableReplayBtn();

                if (isComplete) {
                    showFeedbackSection();
                } else {
                    endSessionBtn.disabled = false;
                }
            });
        } else {
            recordedBlob = null;
            recordingChunks = [];
            if (isComplete) {
                showFeedbackSection();
            } else {
                enableRecording();
                endSessionBtn.disabled = false;
            }
        }
    } catch (error) {
        recordingStatus.textContent = "Connection error — try again";
        speakingBubble.classList.add("hidden");
        enableRecording();
    }
}

async function endSession() {
    if (!confirm("End conversation and get feedback?")) return;
    disableRecording();
    endSessionBtn.disabled = true;
    recordingStatus.textContent = "Ending conversation...";
    await getFeedback();
}

async function getFeedback() {
    showFeedbackSection();
    getFeedbackBtn.textContent = "Generating...";
    getFeedbackBtn.disabled = true;

    try {
        const response = await fetch(getFeedbackApiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({})
        });

        const data = await response.json();
        if (data.success) {
            displayFeedback(data.feedback);
        }
    } catch (error) {
        getFeedbackBtn.textContent = "Error - Retry";
        getFeedbackBtn.disabled = false;
    }
}


// ========== EVENT LISTENERS ==========

// Language card selection
langCards.forEach((card) => {
    card.addEventListener("click", () => {
        langCards.forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
        selectedLanguage = card.dataset.lang;
        if (languageSelect) languageSelect.value = selectedLanguage;

        scenarioSection.classList.remove("hidden");
        scenarioSection.scrollIntoView({ behavior: "smooth", block: "start" });

        selectedScenario = null;
        scenarioOptions.forEach((c) => c.classList.remove("selected"));
        beginSessionBtn.disabled = true;
    });
});

// Scenario card selection
scenarioOptions.forEach((option) => {
    option.addEventListener("click", () => {
        scenarioOptions.forEach((c) => c.classList.remove("selected"));
        option.classList.add("selected");
        selectedScenario = option.dataset.scenario;
        if (scenarioSelect) scenarioSelect.value = selectedScenario;
        checkBeginReady();
    });
});

// Difficulty card selection (NEW)
difficultyCards.forEach((card) => {
    card.addEventListener("click", () => {
        difficultyCards.forEach((c) => c.classList.remove("selected"));
        card.classList.add("selected");
        selectedDifficulty = card.dataset.level;
        checkBeginReady();
    });
});

function checkBeginReady() {
    // Require language + scenario. Difficulty is optional (defaults to intermediate)
    beginSessionBtn.disabled = !(selectedLanguage && selectedScenario);
}

beginSessionBtn.addEventListener("click", () => {
    if (!selectedLanguage || !selectedScenario) return;
    const diff = selectedDifficulty || "intermediate";
    showSessionPanel(selectedLanguage, selectedScenario, diff);
});

startSessionBtn.addEventListener("click", startSession);

recordBtn.addEventListener("click", () => {
    if (isSpeaking || recordBtn.disabled) return;
    if (!mediaRecorder || mediaRecorder.state === "inactive") {
        startRecording();
    } else {
        stopRecording();
    }
});

submitBtn.addEventListener("click", submitResponse);
endSessionBtn.addEventListener("click", endSession);
getFeedbackBtn.addEventListener("click", getFeedback);
newSessionBtn.addEventListener("click", resetToWelcome);

// Replay button (NEW)
replayBtn.addEventListener("click", () => {
    if (lastAudioBlob) {
        replayAudioBlob(lastAudioBlob);
    }
});