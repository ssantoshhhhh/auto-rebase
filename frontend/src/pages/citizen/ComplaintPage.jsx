import { useState, useRef, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import api from "../../utils/api";
import toast from "react-hot-toast";

const STAGES = {
  SAFETY_CHECK: { label: "Safety Check", icon: "🛡️", progress: 10 },
  OPEN_NARRATIVE: { label: "Your Story", icon: "💬", progress: 25 },
  STRUCTURED_EXTRACTION: { label: "Details", icon: "📋", progress: 45 },
  MISSING_DATA_LOOP: { label: "Follow-up", icon: "🔍", progress: 60 },
  THREAT_DETECTION: { label: "Assessment", icon: "⚠️", progress: 75 },
  SUMMARY_GENERATION: { label: "Summary", icon: "📄", progress: 88 },
  USER_CONFIRMATION: { label: "Confirm", icon: "✅", progress: 95 },
  EMERGENCY: { label: "EMERGENCY", icon: "🚨", progress: 100 },
  COMPLETE: { label: "Filed!", icon: "🎉", progress: 100 },
};

export default function ComplaintPage() {
  const { user, logoutCitizen } = useAuth();
  const navigate = useNavigate();

  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [stage, setStage] = useState("LOADING");
  const [isLoading, setIsLoading] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isEmergency, setIsEmergency] = useState(false);
  const [riskScore, setRiskScore] = useState(0);
  const [input, setInput] = useState("");
  const [finalResult, setFinalResult] = useState(null);
  const [legalConfirmed, setLegalConfirmed] = useState(false);
  const [transcript, setTranscript] = useState([]);
  const [locationGranted, setLocationGranted] = useState(false);
  const [userLocation, setUserLocation] = useState(null);

  const messagesEndRef = useRef(null);
  const recognitionRef = useRef(null);
  const inputRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };
  useEffect(scrollToBottom, [messages]);

  // Get user location
  useEffect(() => {
    navigator.geolocation?.getCurrentPosition(
      (pos) => {
        setUserLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
        });
        setLocationGranted(true);
      },
      () => setLocationGranted(false),
    );
  }, []);

  // Initialize AI session
  useEffect(() => {
    startSession();
  }, []);

  const startSession = async () => {
    setStage("LOADING");
    try {
      const res = await api.post("/api/complaints/start-session", {
        language: user?.language || "en",
        latitude: userLocation?.lat,
        longitude: userLocation?.lng,
      });
      setSessionId(res.data.sessionId);
      setStage("SAFETY_CHECK");
      addAIMessage(
        res.data.greeting || "Hello! Are you safe right now?",
        "SAFETY_CHECK",
      );
    } catch (err) {
      setStage("SAFETY_CHECK");
      addAIMessage(
        "Hello! I'm REVA, your complaint assistant. Are you safe right now?",
        "SAFETY_CHECK",
      );
      setSessionId("fallback-" + Date.now());
    }
  };

  const addAIMessage = (text, stage) => {
    setMessages((prev) => [
      ...prev,
      {
        role: "ai",
        text,
        stage,
        timestamp: new Date(),
        id: Date.now(),
      },
    ]);
  };

  const addUserMessage = (text) => {
    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        text,
        timestamp: new Date(),
        id: Date.now(),
      },
    ]);
    setTranscript((prev) => [...prev, `User: ${text}`]);
  };

  const sendMessage = useCallback(
    async (text) => {
      if (!text?.trim() || isLoading) return;
      addUserMessage(text);
      setInput("");
      setIsLoading(true);

      try {
        const res = await api.post("/api/complaints/chat", {
          sessionId,
          message: text,
          language: user?.language || "en",
        });

        setStage(res.data.stage);
        if (res.data.riskScore !== undefined) setRiskScore(res.data.riskScore);
        if (res.data.isEmergency) setIsEmergency(true);

        addAIMessage(res.data.response, res.data.stage);

        if (res.data.isComplete) {
          // Auto submit
          handleFinalSubmit();
        }

        // Play audio response
        if (res.data.audioBase64) {
          playAudio(res.data.audioBase64);
        }
      } catch (err) {
        if (["SAFETY_CHECK", "OPEN_NARRATIVE"].includes(stage)) {
          addAIMessage(
            "Please continue describing your complaint. I'm here to help.",
            stage,
          );
        } else {
          toast.error("Connection issue. Please try again.");
        }
      } finally {
        setIsLoading(false);
      }
    },
    [sessionId, isLoading, stage, user],
  );

  const playAudio = (base64) => {
    try {
      const audio = new Audio(`data:audio/wav;base64,${base64}`);
      audio.play().catch(() => {});
    } catch (e) {}
  };

  const handleFinalSubmit = async () => {
    if (!legalConfirmed) return;

    setIsLoading(true);
    try {
      const res = await api.post("/api/complaints/submit", {
        sessionId,
        transcript: transcript.join("\n"),
        latitude: userLocation?.lat,
        longitude: userLocation?.lng,
        legalConfirmed: true,
        isAnonymous: user?.isAnonymous,
      });
      setFinalResult(res.data);
      setStage("COMPLETE");
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to submit complaint");
    } finally {
      setIsLoading(false);
    }
  };

  // Speech Recognition
  const startListening = () => {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast.error("Speech recognition not supported in this browser");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = true;

    const langMap = {
      en: "en-IN",
      hi: "hi-IN",
      ta: "ta-IN",
      te: "te-IN",
      kn: "kn-IN",
      mr: "mr-IN",
      bn: "bn-BD",
      gu: "gu-IN",
    };
    recognition.lang = langMap[user?.language] || "en-IN";

    recognition.onstart = () => setIsListening(true);

    recognition.onresult = (event) => {
      const text = Array.from(event.results)
        .map((r) => r[0].transcript)
        .join("");
      setInput(text);
    };

    recognition.onend = () => {
      setIsListening(false);
      if (input) sendMessage(input);
    };

    recognition.onerror = () => {
      setIsListening(false);
      toast.error("Could not capture voice. Please try again.");
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const stopListening = () => {
    recognitionRef.current?.stop();
    setIsListening(false);
  };

  const currentStageInfo = STAGES[stage] || {
    label: stage,
    icon: "💬",
    progress: 50,
  };

  // COMPLETE screen
  if (stage === "COMPLETE" && finalResult) {
    return (
      <div
        style={{
          minHeight: "100vh",
          background: "var(--clr-bg)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
        }}
      >
        <div
          style={{
            maxWidth: "560px",
            width: "100%",
            textAlign: "center",
            animation: "fadeIn 0.5s ease",
          }}
        >
          <div style={{ fontSize: "4rem", marginBottom: "16px" }}>🎉</div>
          <h2 style={{ marginBottom: "8px" }}>Complaint Filed Successfully!</h2>

          <div
            className="card"
            style={{ marginTop: "24px", padding: "24px", textAlign: "left" }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "16px",
              }}
            >
              <span
                style={{ color: "var(--clr-text-muted)", fontSize: "0.85rem" }}
              >
                Tracking ID
              </span>
              <span
                style={{
                  fontFamily: "monospace",
                  fontWeight: 700,
                  fontSize: "1.1rem",
                  color: "var(--clr-primary-light)",
                  background: "rgba(59,130,246,0.1)",
                  padding: "4px 12px",
                  borderRadius: "6px",
                }}
              >
                {finalResult.trackingId}
              </span>
            </div>

            <div className="divider" />

            <div style={{ display: "grid", gap: "12px" }}>
              <Row label="Station" value={finalResult.station} />
              <Row label="Priority" value={finalResult.priority} badge />
              <Row
                label="Emergency"
                value={finalResult.isEmergency ? "Yes — Flagged" : "No"}
              />
            </div>
          </div>

          <p
            style={{
              fontSize: "0.85rem",
              color: "var(--clr-text-muted)",
              margin: "16px 0",
            }}
          >
            Save your tracking ID to check status updates.
          </p>

          <div
            style={{
              display: "flex",
              gap: "12px",
              justifyContent: "center",
              flexWrap: "wrap",
            }}
          >
            <button
              className="btn btn-primary"
              onClick={() => navigate(`/track/${finalResult.trackingId}`)}
            >
              Track Complaint →
            </button>
            <button
              className="btn btn-outline"
              onClick={() => navigate("/my-complaints")}
            >
              My Complaints
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        background: "var(--clr-bg)",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Top bar */}
      <div
        style={{
          background: "rgba(8,12,20,0.9)",
          backdropFilter: "blur(12px)",
          borderBottom: "1px solid var(--clr-border)",
          padding: "0 24px",
          height: "60px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          position: "sticky",
          top: 0,
          zIndex: 50,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <span style={{ fontSize: "1.2rem" }}>🛡️</span>
          <span
            style={{
              fontFamily: "var(--font-display)",
              fontWeight: 700,
              fontSize: "1rem",
            }}
          >
            REVA AI
          </span>
        </div>

        {/* Stage progress */}
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "1.2rem" }}>{currentStageInfo.icon}</span>
          <div>
            <div
              style={{
                fontSize: "0.75rem",
                color: "var(--clr-text-faint)",
                lineHeight: 1,
              }}
            >
              Stage
            </div>
            <div
              style={{
                fontSize: "0.85rem",
                fontWeight: 600,
                color: isEmergency ? "#ff3b30" : "var(--clr-text)",
              }}
            >
              {currentStageInfo.label}
            </div>
          </div>
          {riskScore > 0 && (
            <div
              style={{
                padding: "4px 10px",
                borderRadius: "12px",
                fontSize: "0.75rem",
                fontWeight: 700,
                background:
                  riskScore >= 80
                    ? "rgba(239,68,68,0.2)"
                    : riskScore >= 50
                      ? "rgba(245,158,11,0.2)"
                      : "rgba(16,185,129,0.2)",
                color:
                  riskScore >= 80
                    ? "#f87171"
                    : riskScore >= 50
                      ? "#fbbf24"
                      : "#34d399",
              }}
            >
              Risk: {riskScore}
            </div>
          )}
        </div>

        <button
          className="btn btn-ghost btn-sm"
          onClick={logoutCitizen}
          style={{ fontSize: "0.8rem" }}
        >
          Logout
        </button>
      </div>

      {/* Emergency Banner */}
      {isEmergency && (
        <div
          className="emergency-banner"
          style={{ margin: "12px 16px", borderRadius: "12px" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span
              style={{ fontSize: "1.5rem", animation: "pulseDot 1s infinite" }}
            >
              🚨
            </span>
            <div style={{ flex: 1 }}>
              <div
                style={{
                  fontWeight: 700,
                  color: "#ff3b30",
                  fontSize: "0.95rem",
                }}
              >
                Emergency Detected
              </div>
              <div
                style={{ fontSize: "0.8rem", color: "var(--clr-text-muted)" }}
              >
                Your case is being escalated with priority
              </div>
            </div>
            <div style={{ display: "flex", gap: "8px" }}>
              <a href="tel:112" className="btn btn-danger btn-sm">
                112
              </a>
              <a href="tel:100" className="btn btn-outline btn-sm">
                100
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Progress Bar */}
      <div style={{ height: "3px", background: "var(--clr-border)" }}>
        <div
          style={{
            height: "100%",
            width: `${currentStageInfo.progress}%`,
            background: isEmergency
              ? "var(--grad-danger)"
              : "var(--grad-primary)",
            transition: "width 0.5s ease",
          }}
        />
      </div>

      {/* Chat Area */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "16px",
          maxWidth: "800px",
          margin: "0 auto",
          width: "100%",
          paddingBottom: "160px",
        }}
      >
        {stage === "LOADING" && (
          <div style={{ textAlign: "center", padding: "48px" }}>
            <div
              style={{
                width: 48,
                height: 48,
                border: "3px solid var(--clr-border)",
                borderTopColor: "var(--clr-primary)",
                borderRadius: "50%",
                animation: "spin 1s linear infinite",
                margin: "0 auto 12px",
              }}
            />
            <p style={{ color: "var(--clr-text-muted)" }}>
              Connecting to REVA AI Agent...
            </p>
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            style={{
              display: "flex",
              justifyContent: msg.role === "user" ? "flex-end" : "flex-start",
              marginBottom: "16px",
              animation: "fadeIn 0.3s ease",
            }}
          >
            {msg.role === "ai" && (
              <div
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "var(--grad-primary)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "14px",
                  flexShrink: 0,
                  marginRight: "10px",
                  marginTop: "4px",
                }}
              >
                🛡️
              </div>
            )}

            <div
              style={{
                maxWidth: "72%",
                padding: "12px 16px",
                borderRadius:
                  msg.role === "user"
                    ? "18px 18px 4px 18px"
                    : "18px 18px 18px 4px",
                background:
                  msg.role === "user"
                    ? "linear-gradient(135deg, var(--clr-primary), var(--clr-accent))"
                    : "var(--clr-surface)",
                border:
                  msg.role === "ai" ? "1px solid var(--clr-border)" : "none",
                color: "var(--clr-text)",
                fontSize: "0.9rem",
                lineHeight: 1.6,
              }}
            >
              {msg.text}
              <div
                style={{
                  fontSize: "0.7rem",
                  color:
                    msg.role === "user"
                      ? "rgba(255,255,255,0.6)"
                      : "var(--clr-text-faint)",
                  marginTop: "4px",
                  textAlign: "right",
                }}
              >
                {msg.timestamp.toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
            </div>
          </div>
        ))}

        {isLoading && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              animation: "fadeIn 0.3s ease",
            }}
          >
            <div
              style={{
                width: 32,
                height: 32,
                borderRadius: "50%",
                background: "var(--grad-primary)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "14px",
                flexShrink: 0,
              }}
            >
              🛡️
            </div>
            <div
              style={{
                background: "var(--clr-surface)",
                border: "1px solid var(--clr-border)",
                borderRadius: "18px 18px 18px 4px",
                padding: "12px 16px",
              }}
            >
              <div style={{ display: "flex", gap: "4px" }}>
                {[0, 1, 2].map((i) => (
                  <div
                    key={i}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: "var(--clr-primary)",
                      animation: `pulse 1s ${i * 0.2}s infinite`,
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input Area */}
      <div
        style={{
          position: "fixed",
          bottom: 0,
          left: 0,
          right: 0,
          padding: "16px",
          background: "rgba(8,12,20,0.95)",
          backdropFilter: "blur(16px)",
          borderTop: "1px solid var(--clr-border)",
        }}
      >
        {/* Legal confirmation (show when near complete) */}
        {["SUMMARY_GENERATION", "USER_CONFIRMATION"].includes(stage) &&
          !legalConfirmed && (
            <div
              style={{
                maxWidth: "800px",
                margin: "0 auto 12px",
                display: "flex",
                alignItems: "flex-start",
                gap: "10px",
                background: "rgba(16,185,129,0.08)",
                border: "1px solid rgba(16,185,129,0.2)",
                borderRadius: "10px",
                padding: "10px 14px",
              }}
            >
              <input
                type="checkbox"
                id="legal-confirm"
                checked={legalConfirmed}
                onChange={(e) => setLegalConfirmed(e.target.checked)}
                style={{ marginTop: "2px", cursor: "pointer" }}
              />
              <label
                htmlFor="legal-confirm"
                style={{
                  fontSize: "0.8rem",
                  color: "var(--clr-text-muted)",
                  cursor: "pointer",
                  lineHeight: 1.5,
                }}
              >
                I confirm this information is accurate and true to the best of
                my knowledge. I understand filing a false complaint is an
                offense under Indian law.
              </label>
            </div>
          )}

        <div
          style={{
            maxWidth: "800px",
            margin: "0 auto",
            display: "flex",
            gap: "10px",
            alignItems: "flex-end",
          }}
        >
          {/* Voice button */}
          <button
            id="voice-btn"
            onClick={isListening ? stopListening : startListening}
            disabled={isLoading}
            style={{
              width: 48,
              height: 48,
              borderRadius: "50%",
              border: "none",
              background: isListening
                ? "var(--grad-danger)"
                : "var(--clr-surface-2)",
              cursor: "pointer",
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "20px",
              animation: isListening ? "pulseDot 1.5s infinite" : "none",
              transition: "all 0.2s",
            }}
          >
            {isListening ? "⏹️" : "🎙️"}
          </button>

          {/* Waveform when listening */}
          {isListening && (
            <div className="voice-wave">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div
                  key={i}
                  className="voice-wave-bar"
                  style={{ animationDelay: `${i * 0.1}s` }}
                />
              ))}
            </div>
          )}

          {/* Text input */}
          <textarea
            id="chat-input"
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage(input);
              }
            }}
            placeholder={
              isListening ? "Listening..." : "Type your message or use voice..."
            }
            disabled={isLoading || isListening}
            className="input"
            style={{
              flex: 1,
              resize: "none",
              minHeight: "48px",
              maxHeight: "120px",
              borderRadius: "24px",
              paddingRight: "16px",
            }}
            rows={1}
          />

          {/* Send button */}
          <button
            id="send-btn"
            onClick={() => sendMessage(input)}
            disabled={isLoading || !input.trim()}
            className="btn btn-primary"
            style={{
              width: 48,
              height: 48,
              padding: 0,
              borderRadius: "50%",
              flexShrink: 0,
            }}
          >
            →
          </button>
        </div>

        {/* Quick suggestions */}
        {messages.length > 0 &&
          messages[messages.length - 1]?.role === "ai" &&
          stage === "SAFETY_CHECK" && (
            <div
              style={{
                maxWidth: "800px",
                margin: "8px auto 0",
                display: "flex",
                gap: "8px",
                flexWrap: "wrap",
              }}
            >
              {["Yes, I am safe", "No, I need help"].map((suggestion) => (
                <button
                  key={suggestion}
                  onClick={() => sendMessage(suggestion)}
                  style={{
                    padding: "6px 12px",
                    borderRadius: "20px",
                    border: "1px solid var(--clr-border)",
                    background: "var(--clr-surface)",
                    color: "var(--clr-text-muted)",
                    fontSize: "0.8rem",
                    cursor: "pointer",
                    transition: "all 0.15s",
                    fontFamily: "var(--font-sans)",
                  }}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}
      </div>
    </div>
  );
}

function Row({ label, value, badge }) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        fontSize: "0.9rem",
      }}
    >
      <span style={{ color: "var(--clr-text-muted)" }}>{label}</span>
      <span
        style={{
          fontWeight: 500,
          color: badge && value === "EMERGENCY" ? "#ff3b30" : "var(--clr-text)",
        }}
      >
        {value}
      </span>
    </div>
  );
}
