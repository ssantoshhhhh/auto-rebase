import os
import uuid
import json
import logging
import base64
import asyncio
from typing import Optional, Dict, Any
from datetime import datetime

from fastapi import FastAPI, HTTPException, Header, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from dotenv import load_dotenv

from app.agents.complaint_agent import ComplaintAgent
from app.services.speech_service import SpeechService
from app.services.session_store import SessionStore

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)

app = FastAPI(
    title="REVA-AI Complaint Intelligence Service",
    description="Agentic AI microservice for complaint intake, structuring, and risk assessment",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize services
session_store = SessionStore()
speech_service = SpeechService()

INTERNAL_SECRET = os.getenv("INTERNAL_SECRET", "internal-service-secret")

def verify_internal_secret(x_internal_secret: str = Header(None)):
    if x_internal_secret != INTERNAL_SECRET:
        raise HTTPException(status_code=403, detail="Unauthorized internal request")
    return True

# ======================== Models ========================

class StartSessionRequest(BaseModel):
    userId: str
    language: str = "en"
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    stationId: Optional[str] = None

class ChatRequest(BaseModel):
    sessionId: str
    userId: str
    language: str = "en"
    message: Optional[str] = None
    audioBase64: Optional[str] = None

class FinalizeRequest(BaseModel):
    sessionId: str
    transcript: Optional[str] = None

# ======================== Routes ========================

@app.get("/health")
async def health():
    return {"status": "ok", "service": "REVA-AI Intelligence", "timestamp": datetime.utcnow().isoformat()}

@app.post("/session/start")
async def start_session(
    req: StartSessionRequest,
    authorized: bool = Depends(verify_internal_secret)
):
    try:
        session_id = str(uuid.uuid4())
        
        agent = ComplaintAgent(
            session_id=session_id,
            user_id=req.userId,
            language=req.language,
        )
        
        greeting = agent.get_greeting()
        session_store.save_session(session_id, agent.get_state())
        
        logger.info(f"Session started: {session_id} for user {req.userId} in lang={req.language}")
        
        return {
            "sessionId": session_id,
            "greeting": greeting,
            "stage": "SAFETY_CHECK",
            "language": req.language,
        }
    except Exception as e:
        logger.error(f"Failed to start session: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/session/chat")
async def chat(
    req: ChatRequest,
    authorized: bool = Depends(verify_internal_secret)
):
    try:
        state = session_store.get_session(req.sessionId)
        if not state:
            raise HTTPException(status_code=404, detail="Session not found or expired")
        
        agent = ComplaintAgent.from_state(state)
        
        # Handle voice input
        user_text = req.message
        if req.audioBase64 and not user_text:
            audio_bytes = base64.b64decode(req.audioBase64)
            user_text = await speech_service.transcribe(audio_bytes, req.language)
            if not user_text:
                return {
                    "response": "I couldn't understand the audio. Could you please repeat?",
                    "stage": agent.current_stage,
                    "isComplete": False,
                    "transcript": "",
                }
        
        # Process through agent
        result = await agent.process_message(user_text)
        
        # Save updated state
        session_store.save_session(req.sessionId, agent.get_state())
        
        # Generate TTS audio response
        audio_b64 = None
        if result.get("response"):
            audio_bytes = await speech_service.synthesize(result["response"], req.language)
            if audio_bytes:
                audio_b64 = base64.b64encode(audio_bytes).decode()
        
        return {
            "response": result["response"],
            "stage": result["stage"],
            "isComplete": result.get("isComplete", False),
            "extractedData": result.get("extractedData"),
            "riskScore": result.get("riskScore"),
            "isEmergency": result.get("isEmergency", False),
            "transcript": user_text,
            "audioBase64": audio_b64,
            "missingFields": result.get("missingFields", []),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Chat error for session {req.sessionId}: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/session/finalize")
async def finalize_session(
    req: FinalizeRequest,
    authorized: bool = Depends(verify_internal_secret)
):
    try:
        state = session_store.get_session(req.sessionId)
        if not state:
            # Try to do a cold analysis from transcript
            if req.transcript:
                agent = ComplaintAgent(session_id=req.sessionId, user_id="unknown", language="en")
                return await agent.analyze_transcript(req.transcript)
            raise HTTPException(status_code=404, detail="Session not found")
        
        agent = ComplaintAgent.from_state(state)
        result = await agent.generate_final_report()
        
        # Clean up session
        session_store.delete_session(req.sessionId)
        
        return result
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Finalize error: {e}")
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=int(os.getenv("PORT", 8000)), reload=True)
