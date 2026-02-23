import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import api from "../../utils/api";
import toast from "react-hot-toast";

const LANGUAGES = [
  { code: "en", native: "English" },
  { code: "hi", native: "हिंदी" },
  { code: "ta", native: "தமிழ்" },
  { code: "te", native: "తెలుగు" },
  { code: "kn", native: "ಕನ್ನಡ" },
  { code: "mr", native: "ಮರಾठी" },
  { code: "bn", native: "বাংলা" },
  { code: "gu", native: "ગુજરાતી" },
];

export default function LoginPage() {
  const [step, setStep] = useState("form"); // 'form' | 'otp'
  const [aadhaar, setAadhaar] = useState("");
  const [otp, setOtp] = useState("");
  const [language, setLanguage] = useState("en");
  const [loading, setLoading] = useState(false);
  const [masked, setMasked] = useState("");
  const [devOtp, setDevOtp] = useState("");
  const [otpCells, setOtpCells] = useState(["", "", "", "", "", ""]);

  const navigate = useNavigate();
  const { loginCitizen } = useAuth();

  const formatAadhaar = (val) => {
    const digits = val.replace(/\D/g, "").slice(0, 12);
    return digits.replace(/(\d{4})(\d{0,4})(\d{0,4})/, (_, a, b, c) =>
      [a, b, c].filter(Boolean).join("-"),
    );
  };
  const rawAadhaar = () => aadhaar.replace(/-/g, "");

  const handleOtpCell = (i, val) => {
    const v = val.replace(/\D/g, "").slice(-1);
    const cells = [...otpCells];
    cells[i] = v;
    setOtpCells(cells);
    setOtp(cells.join(""));
    if (v && i < 5) {
      document.getElementById(`otp-cell-${i + 1}`)?.focus();
    }
  };
  const handleOtpKeyDown = (i, e) => {
    if (e.key === "Backspace" && !otpCells[i] && i > 0) {
      document.getElementById(`otp-cell-${i - 1}`)?.focus();
    }
  };

  const sendOtp = async () => {
    const digits = rawAadhaar();
    if (digits.length !== 12) {
      toast.error("Enter your complete 12-digit Aadhaar number");
      return;
    }
    setLoading(true);
    try {
      const res = await api.post("/api/auth/send-otp", {
        aadhaar: digits,
        language,
      });
      setMasked(res.data.aadhaarMasked);
      if (res.data.devOtp) setDevOtp(res.data.devOtp);
      setStep("otp");
      setOtpCells(["", "", "", "", "", ""]);
      toast.success(res.data.message);
    } catch (err) {
      toast.error(err.response?.data?.error || "Failed to send OTP");
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async () => {
    const fullOtp = otpCells.join("");
    if (fullOtp.length !== 6) {
      toast.error("Enter 6-digit OTP");
      return;
    }
    setLoading(true);
    try {
      const res = await api.post("/api/auth/verify-otp", {
        aadhaar: rawAadhaar(),
        otp: fullOtp,
        language,
      });
      loginCitizen(res.data.user, res.data.accessToken);
      toast.success("Successfully logged in!");
      navigate("/complaint");
    } catch (err) {
      toast.error(err.response?.data?.error || "Invalid OTP");
    } finally {
      setLoading(false);
    }
  };

  const continueAnonymous = async () => {
    setLoading(true);
    try {
      const res = await api.post("/api/auth/anonymous", { language });
      loginCitizen(res.data.user, res.data.accessToken);
      toast.success("Entering as Anonymous");
      navigate("/complaint");
    } catch {
      toast.error("Failed to create anonymous session");
    } finally {
      setLoading(false);
    }
  };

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
      <div style={{ width: "100%", maxWidth: "460px" }}>
        <div style={{ textAlign: "center", marginBottom: "32px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "12px",
              marginBottom: "16px",
            }}
          >
            <div
              style={{
                width: 40,
                height: 40,
                background: "var(--grad-primary)",
                borderRadius: "10px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "20px",
              }}
            >
              🛡️
            </div>
            <span
              style={{
                fontSize: "1.5rem",
                fontWeight: 700,
                color: "white",
                letterSpacing: "0.5px",
              }}
            >
              REVA AI
            </span>
          </div>
          <h1
            style={{ fontSize: "1.75rem", color: "white", marginBottom: "8px" }}
          >
            {step === "form" ? "Aadhaar Login" : "Enter OTP"}
          </h1>
          <p style={{ color: "var(--clr-text-muted)", fontSize: "0.9rem" }}>
            {step === "form"
              ? "OTP will be sent to your Aadhaar-linked mobile"
              : `OTP sent to mobile linked with ${masked}`}
          </p>
        </div>

        <div className="card" style={{ padding: "32px" }}>
          {step === "form" ? (
            <div>
              <div
                style={{
                  background: "rgba(59,130,246,0.1)",
                  border: "1px solid rgba(59,130,246,0.2)",
                  borderRadius: "8px",
                  padding: "12px",
                  marginBottom: "24px",
                  fontSize: "0.8rem",
                  color: "var(--clr-text-muted)",
                }}
              >
                🔒 Your Aadhaar is verified securely via IDfy. Only the last 4
                digits are stored.
              </div>

              <div className="form-group">
                <label className="label">Aadhaar Number</label>
                <input
                  type="text"
                  className="input"
                  style={{
                    textAlign: "center",
                    letterSpacing: "0.15em",
                    fontSize: "1.2rem",
                    fontFamily: "monospace",
                  }}
                  value={aadhaar}
                  onChange={(e) => setAadhaar(formatAadhaar(e.target.value))}
                  placeholder="XXXX-XXXX-XXXX"
                  maxLength={14}
                />
                <div style={{ display: "flex", gap: "3px", marginTop: "8px" }}>
                  {Array.from({ length: 12 }).map((_, i) => (
                    <div
                      key={i}
                      style={{
                        flex: 1,
                        height: "3px",
                        borderRadius: "2px",
                        background:
                          i < rawAadhaar().length
                            ? "var(--clr-primary)"
                            : "var(--clr-surface-2)",
                      }}
                    />
                  ))}
                </div>
              </div>

              <button
                className="btn btn-primary w-full"
                style={{ marginTop: "24px", height: "50px" }}
                onClick={sendOtp}
                disabled={loading || rawAadhaar().length !== 12}
              >
                {loading ? "Requesting OTP..." : "Send Aadhaar OTP →"}
              </button>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  margin: "24px 0",
                  gap: "16px",
                }}
              >
                <div
                  style={{
                    flex: 1,
                    height: "1px",
                    background: "var(--clr-border)",
                  }}
                />
                <span
                  style={{ fontSize: "0.8rem", color: "var(--clr-text-faint)" }}
                >
                  OR
                </span>
                <div
                  style={{
                    flex: 1,
                    height: "1px",
                    background: "var(--clr-border)",
                  }}
                />
              </div>

              <button
                className="btn btn-outline w-full"
                onClick={continueAnonymous}
              >
                File Anonymously
              </button>
            </div>
          ) : (
            <div>
              {devOtp && (
                <div
                  style={{
                    background: "rgba(245,158,11,0.1)",
                    border: "1px solid rgba(245,158,11,0.3)",
                    borderRadius: "8px",
                    padding: "12px",
                    marginBottom: "20px",
                    color: "#fbbf24",
                    textAlign: "center",
                    fontSize: "0.9rem",
                  }}
                >
                  🔧 Dev Mode OTP: <strong>{devOtp}</strong>
                </div>
              )}

              <div className="form-group">
                <label
                  className="label"
                  style={{ textAlign: "center", display: "block" }}
                >
                  Verification Code
                </label>
                <div
                  style={{
                    display: "flex",
                    gap: "10px",
                    justifyContent: "center",
                    marginTop: "12px",
                  }}
                >
                  {otpCells.map((cell, i) => (
                    <input
                      key={i}
                      id={`otp-cell-${i}`}
                      type="text"
                      className="input"
                      style={{
                        width: "46px",
                        height: "56px",
                        textAlign: "center",
                        fontSize: "1.5rem",
                        fontWeight: 700,
                        background: cell
                          ? "rgba(59,130,246,0.1)"
                          : "var(--clr-bg-3)",
                        borderColor: cell
                          ? "var(--clr-primary)"
                          : "var(--clr-border)",
                      }}
                      value={cell}
                      onChange={(e) => handleOtpCell(i, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(i, e)}
                    />
                  ))}
                </div>
              </div>

              <button
                className="btn btn-primary w-full"
                style={{ marginTop: "24px", height: "50px" }}
                onClick={verifyOtp}
                disabled={loading || otpCells.join("").length !== 6}
              >
                {loading ? "Verifying..." : "Verify & Continue"}
              </button>

              <button
                className="btn btn-ghost w-full"
                style={{ marginTop: "12px" }}
                onClick={() => setStep("form")}
              >
                ← Back
              </button>
            </div>
          )}
        </div>

        <div style={{ marginTop: "32px", textAlign: "center" }}>
          <p
            style={{
              color: "var(--clr-text-faint)",
              fontSize: "0.8rem",
              marginBottom: "12px",
            }}
          >
            Select Language
          </p>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "8px",
            }}
          >
            {LANGUAGES.map((l) => (
              <button
                key={l.code}
                onClick={() => setLanguage(l.code)}
                style={{
                  padding: "4px 12px",
                  borderRadius: "20px",
                  fontSize: "0.75rem",
                  cursor: "pointer",
                  background:
                    language === l.code
                      ? "var(--clr-primary)"
                      : "var(--clr-surface-1)",
                  color:
                    language === l.code ? "white" : "var(--clr-text-muted)",
                  border: "none",
                  transition: "all 0.2s",
                }}
              >
                {l.native}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
