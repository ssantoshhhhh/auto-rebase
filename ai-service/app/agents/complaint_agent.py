import os
import json
import asyncio
import logging
from typing import Optional, Dict, Any, List
from openai import AzureOpenAI

logger = logging.getLogger(__name__)

AZURE_ENDPOINT = os.getenv("AZURE_OPENAI_ENDPOINT", "https://lakshman.openai.azure.com/")
AZURE_KEY = os.getenv("AZURE_OPENAI_KEY")
AZURE_DEPLOYMENT = os.getenv("AZURE_OPENAI_DEPLOYMENT", "sih-vision")
AZURE_API_VERSION = os.getenv("AZURE_OPENAI_API_VERSION", "2024-12-01-preview")

# Complaint intake stages
STAGES = [
    "SAFETY_CHECK",
    "OPEN_NARRATIVE",
    "STRUCTURED_EXTRACTION",
    "MISSING_DATA_LOOP",
    "THREAT_DETECTION",
    "SUMMARY_GENERATION",
    "USER_CONFIRMATION",
    "COMPLETE",
]

REQUIRED_FIELDS = [
    "incident_type",
    "incident_date",
    "incident_location",
    "description",
]

RISK_KEYWORDS = {
    "emergency": ["help me", "danger", "attack", "emergency", "killing", "dying", "hostage", "bomb", "gun", "shoot"],
    "high": ["weapon", "kidnap", "rape", "sexual assault", "domestic violence", "child abuse", "suicide", "murder", "threat"],
    "moderate": ["theft", "robbery", "fraud", "cheating", "harassment", "assault", "accident"],
}

LANGUAGE_GREETINGS = {
    "en": "Hello, I'm your AI complaint assistant. Before we begin, are you safe right now? (Yes/No)",
    "hi": "नमस्ते, मैं आपका AI शिकायत सहायक हूँ। शुरू करने से पहले, क्या आप अभी सुरक्षित हैं?",
    "ta": "வணக்கம், நான் உங்கள் AI புகார் உதவியாளர். தொடங்குவதற்கு முன், நீங்கள் இப்போது பாதுகாப்பாக இருக்கிறீர்களா?",
    "te": "నమస్కారం, నేను మీ AI ఫిర్యాదు సహాయకుడిని. ప్రారంభించే ముందు, మీరు ఇప్పుడు సురక్షితంగా ఉన్నారా?",
    "kn": "ನಮಸ್ಕಾರ, ನಾನು ನಿಮ್ಮ AI ದೂರು ಸಹಾಯಕ. ಪ್ರಾರಂಭಿಸುವ ಮೊದಲು, ನೀವು ಈಗ ಸುರಕ್ಷಿತರಾಗಿದ್ದೀರಾ?",
    "mr": "नमस्कार, मी तुमचा AI तक्रार सहाय्यक आहे. सुरू करण्यापूर्वी, तुम्ही आत्ता सुरक्षित आहात का?",
    "bn": "নমস্কার, আমি আপনার AI অভিযোগ সহকারী। শুরু করার আগে, আপনি কি এখন নিরাপদ?",
    "gu": "નમસ્તે, હું તમારો AI ફરિયાદ સહાયક છું. શરૂ કરતા પહેલા, શું તમે હમણાં સુરક્ષિત છો?",
}


class ComplaintAgent:
    def __init__(self, session_id: str, user_id: str, language: str = "en"):
        self.session_id = session_id
        self.user_id = user_id
        self.language = language
        self.current_stage = "SAFETY_CHECK"
        self.conversation_history: List[Dict] = []
        self.extracted_data: Dict[str, Any] = {}
        self.transcript_parts: List[str] = []
        self.risk_score: int = 0
        self.is_emergency: bool = False
        self.missing_fields: List[str] = REQUIRED_FIELDS.copy()
        self.followup_count: int = 0
        self.max_followups: int = 5
        
        # System prompt for the AI agent
        self.system_prompt = self._build_system_prompt()
        
        try:
            self.client = AzureOpenAI(
                azure_endpoint=AZURE_ENDPOINT,
                api_key=AZURE_KEY,
                api_version=AZURE_API_VERSION,
            )
        except Exception as e:
            logger.warning(f"AzureOpenAI init failed: {e}")
            self.client = None

    def _build_system_prompt(self) -> str:
        return f"""You are REVA, an AI-powered police complaint intake officer for India's law enforcement system.

Your role is to:
1. Conduct a structured interview to collect complaint details
2. Be empathetic, professional, and patient
3. Ask clarifying questions one at a time
4. Extract structured information from the conversation
5. Assess threat levels and flag emergencies immediately

Language: Respond ONLY in {self.language}. 
If language is "hi", respond in Hindi. If "ta", respond in Tamil. Otherwise respond in English.

Current Stage: {self.current_stage}

CRITICAL RULES:
- If the user expresses danger/emergency, IMMEDIATELY flag it and provide emergency contacts (100 for Police, 112 for Emergency)
- Never fabricate details - only extract what the user provides
- Maintain a professional, trauma-informed tone
- For sensitive topics (sexual assault, domestic violence, child abuse), use extra care and sensitivity
- After collecting sufficient information, generate a formal FIR-style summary

Required Information to Collect:
- incident_type: Type of crime/complaint
- incident_date: When it occurred
- incident_location: Where it occurred
- accused_description: Description of accused (if applicable)
- victim_details: Information about victim
- witnesses: Any witnesses
- evidence: Any physical/digital evidence
- description: Full incident description

Respond with a single conversational message. Do NOT include JSON or technical content in your responses."""

    def get_greeting(self) -> str:
        return LANGUAGE_GREETINGS.get(self.language, LANGUAGE_GREETINGS["en"])

    async def process_message(self, user_message: str) -> Dict[str, Any]:
        if not user_message:
            return {"response": "I didn't catch that. Could you please repeat?", "stage": self.current_stage, "isComplete": False}

        # Add to transcript
        self.transcript_parts.append(f"User: {user_message}")
        
        # Check for emergency keywords immediately
        if self._detect_immediate_emergency(user_message):
            self.is_emergency = True
            self.risk_score = 100
            return {
                "response": self._get_emergency_response(),
                "stage": "EMERGENCY",
                "isComplete": False,
                "isEmergency": True,
                "riskScore": 100,
            }

        # Add to conversation history
        self.conversation_history.append({
            "role": "user",
            "content": user_message,
        })

        # Stage-based processing
        if self.current_stage == "SAFETY_CHECK":
            response = await self._handle_safety_check(user_message)
        elif self.current_stage == "OPEN_NARRATIVE":
            response = await self._handle_narrative(user_message)
        elif self.current_stage == "STRUCTURED_EXTRACTION":
            response = await self._handle_extraction(user_message)
        elif self.current_stage == "MISSING_DATA_LOOP":
            response = await self._handle_missing_data(user_message)
        elif self.current_stage == "THREAT_DETECTION":
            response = await self._handle_threat_detection(user_message)
        elif self.current_stage == "SUMMARY_GENERATION":
            response = await self._handle_summary(user_message)
        elif self.current_stage == "USER_CONFIRMATION":
            response = await self._handle_confirmation(user_message)
        else:
            response = await self._call_llm()

        return response

    async def _call_llm(self, override_prompt: str = None) -> str:
        if not self.client:
            return "Please describe your complaint in detail. I'm here to help you."
        
        try:
            messages = [{"role": "system", "content": override_prompt or self.system_prompt}]
            messages.extend(self.conversation_history[-20:])  # Keep last 20 turns
            
            response = self.client.chat.completions.create(
                model=AZURE_DEPLOYMENT,
                messages=messages,
                max_tokens=500,
                temperature=0.7,
            )
            
            ai_text = response.choices[0].message.content
            self.conversation_history.append({"role": "assistant", "content": ai_text})
            self.transcript_parts.append(f"AI: {ai_text}")
            return ai_text
        except Exception as e:
            logger.error(f"LLM call failed: {e}")
            return "I apologize for the technical difficulty. Please continue describing your complaint."

    async def _handle_safety_check(self, message: str) -> Dict:
        lower = message.lower()
        
        if any(w in lower for w in ["no", "not safe", "danger", "help", "attack", "unsafe"]):
            self.is_emergency = True
            self.risk_score = 95
            return {
                "response": self._get_emergency_response(),
                "stage": "EMERGENCY",
                "isComplete": False,
                "isEmergency": True,
                "riskScore": 95,
            }
        
        self.current_stage = "OPEN_NARRATIVE"
        self.system_prompt = self.system_prompt.replace("SAFETY_CHECK", "OPEN_NARRATIVE")
        
        narrative_prompt = f"""The user confirmed they are safe. Now ask them to describe what happened in their own words. 
        Be empathetic and ask them to share as many details as they remember.
        Language: {self.language}"""
        
        ai_response = await self._call_llm(self._build_stage_prompt("OPEN_NARRATIVE"))
        return {
            "response": ai_response,
            "stage": "OPEN_NARRATIVE",
            "isComplete": False,
        }

    async def _handle_narrative(self, message: str) -> Dict:
        # Extract initial data from narrative
        self.extracted_data["initial_narrative"] = message
        self._calculate_risk_score(message)
        
        self.current_stage = "STRUCTURED_EXTRACTION"
        
        extract_prompt = self._build_stage_prompt("STRUCTURED_EXTRACTION")
        ai_response = await self._call_llm(extract_prompt)
        
        return {
            "response": ai_response,
            "stage": "STRUCTURED_EXTRACTION",
            "isComplete": False,
            "riskScore": self.risk_score,
        }

    async def _handle_extraction(self, message: str) -> Dict:
        # Try to extract structured data
        self.extracted_data.update(await self._extract_structured_data())
        self._update_missing_fields()
        
        if self.missing_fields and self.followup_count < self.max_followups:
            self.current_stage = "MISSING_DATA_LOOP"
            response = await self._ask_about_missing_field()
            return {"response": response, "stage": "MISSING_DATA_LOOP", "isComplete": False}
        
        self.current_stage = "THREAT_DETECTION"
        response = await self._call_llm(self._build_stage_prompt("THREAT_DETECTION"))
        return {"response": response, "stage": "THREAT_DETECTION", "isComplete": False}

    async def _handle_missing_data(self, message: str) -> Dict:
        # Store the answer
        if self.missing_fields:
            field = self.missing_fields[0]
            self.extracted_data[field] = message
            self.missing_fields.pop(0)
        
        self.followup_count += 1
        
        if self.missing_fields and self.followup_count < self.max_followups:
            response = await self._ask_about_missing_field()
            return {"response": response, "stage": "MISSING_DATA_LOOP", "isComplete": False}
        
        self.current_stage = "SUMMARY_GENERATION"
        response = await self._call_llm(self._build_stage_prompt("SUMMARY_GENERATION"))
        return {"response": response, "stage": "SUMMARY_GENERATION", "isComplete": False}

    async def _handle_threat_detection(self, message: str) -> Dict:
        self._calculate_risk_score(" ".join(self.transcript_parts))
        self.current_stage = "SUMMARY_GENERATION"
        response = await self._call_llm(self._build_stage_prompt("SUMMARY_GENERATION"))
        return {"response": response, "stage": "SUMMARY_GENERATION", "isComplete": False, "riskScore": self.risk_score}

    async def _handle_summary(self, message: str) -> Dict:
        self.current_stage = "USER_CONFIRMATION"
        summary_prompt = f"""Based on our conversation, generate a formal summary of the complaint and ask the user to confirm it is accurate.
        Include: incident type, date, location, and brief description.
        End with: "Do you confirm this information is accurate? (Yes/No)"
        Language: {self.language}"""
        response = await self._call_llm(summary_prompt)
        return {"response": response, "stage": "USER_CONFIRMATION", "isComplete": False}

    async def _handle_confirmation(self, message: str) -> Dict:
        lower = message.lower()
        if any(w in lower for w in ["yes", "correct", "confirm", "ok", "हाँ", "ஆம்", "అవును"]):
            self.current_stage = "COMPLETE"
            closing = await self._call_llm(f"Thank the user and let them know their complaint has been recorded. Tell them they will receive a tracking ID. Language: {self.language}")
            return {
                "response": closing,
                "stage": "COMPLETE",
                "isComplete": True,
                "extractedData": self.extracted_data,
                "riskScore": self.risk_score,
                "isEmergency": self.is_emergency,
            }
        else:
            # Let them correct
            self.current_stage = "OPEN_NARRATIVE"
            response = await self._call_llm(f"The user wants to correct information. Ask them what they would like to change. Language: {self.language}")
            return {"response": response, "stage": "OPEN_NARRATIVE", "isComplete": False}

    async def _extract_structured_data(self) -> Dict:
        """Use LLM to extract structured fields from conversation."""
        if not self.client:
            return {}
        
        full_transcript = "\n".join(self.transcript_parts)
        
        extraction_prompt = f"""Extract structured complaint information from this conversation transcript.
        Return ONLY valid JSON with these fields (null if not mentioned):
        {{
            "incident_type": "type of crime or complaint",
            "incident_date": "date/time of incident",
            "incident_location": "location of incident",
            "accused_name": "name of accused if mentioned",
            "accused_description": "physical description of accused",
            "victim_name": "victim's name",
            "witnesses": "any witnesses mentioned",
            "evidence": "physical or digital evidence mentioned",
            "vehicle_number": "vehicle number if mentioned",
            "weapon": "weapon if mentioned",
            "description": "brief summary"
        }}
        
        Transcript:
        {full_transcript}"""
        
        try:
            response = self.client.chat.completions.create(
                model=AZURE_DEPLOYMENT,
                messages=[
                    {"role": "system", "content": "You are a data extraction assistant. Return only valid JSON."},
                    {"role": "user", "content": extraction_prompt}
                ],
                max_tokens=800,
                temperature=0.1,
            )
            
            content = response.choices[0].message.content.strip()
            # Clean JSON
            if "```json" in content:
                content = content.split("```json")[1].split("```")[0]
            elif "```" in content:
                content = content.split("```")[1].split("```")[0]
            
            return json.loads(content)
        except Exception as e:
            logger.error(f"Extraction failed: {e}")
            return {}

    async def _ask_about_missing_field(self) -> str:
        if not self.missing_fields:
            return ""
        
        field = self.missing_fields[0]
        questions = {
            "incident_type": f"Can you tell me specifically what type of incident this is (e.g., theft, assault, fraud)?",
            "incident_date": f"When did this incident occur? Please provide the date and time if you remember.",
            "incident_location": f"Where exactly did this happen? Please give as much detail as possible.",
            "description": f"Can you provide more details about what happened?",
        }
        return questions.get(field, f"Could you provide more information about {field.replace('_', ' ')}?")

    async def generate_final_report(self) -> Dict:
        """Generate the final structured complaint report."""
        if not self.client:
            return self._fallback_report()
        
        full_transcript = "\n".join(self.transcript_parts)
        
        prompt = f"""Based on this complaint intake conversation, generate a comprehensive complaint report.
        Return ONLY valid JSON:
        {{
            "summary": "FIR-style formal summary (2-3 paragraphs)",
            "structuredData": {{
                "incident_type": "...",
                "incident_date": "...",
                "incident_location": "...",
                "accused": {{}},
                "victim": {{}},
                "witnesses": [],
                "evidence": [],
                "description": "..."
            }},
            "priorityScore": <0-100 integer>,
            "priorityLevel": "<EMERGENCY|HIGH|MODERATE|INFORMATIONAL>",
            "isEmergency": <true|false>,
            "incidentType": "...",
            "tags": ["...", "..."]
        }}
        
        Priority rules:
        - EMERGENCY (90-100): Active threat, weapons, violence in progress
        - HIGH (60-89): Serious crimes, sexual assault, kidnapping
        - MODERATE (30-59): Property crimes, fraud, generalized threats
        - INFORMATIONAL (0-29): Non-urgent complaints
        
        Transcript:
        {full_transcript}"""
        
        try:
            response = self.client.chat.completions.create(
                model=AZURE_DEPLOYMENT,
                messages=[
                    {"role": "system", "content": "You are a legal document assistant. Return only valid JSON."},
                    {"role": "user", "content": prompt}
                ],
                max_tokens=2000,
                temperature=0.1,
            )
            
            content = response.choices[0].message.content.strip()
            if "```json" in content:
                content = content.split("```json")[1].split("```")[0]
            elif "```" in content:
                content = content.split("```")[1].split("```")[0]
            
            result = json.loads(content)
            
            # Override with detected emergency
            if self.is_emergency:
                result["isEmergency"] = True
                result["priorityLevel"] = "EMERGENCY"
                result["priorityScore"] = max(result.get("priorityScore", 0), 90)
            
            return result
        except Exception as e:
            logger.error(f"Final report generation failed: {e}")
            return self._fallback_report()

    async def analyze_transcript(self, transcript: str) -> Dict:
        """Analyze a raw transcript without session context."""
        self.transcript_parts = [transcript]
        self.conversation_history = [{"role": "user", "content": transcript}]
        return await self.generate_final_report()

    def _fallback_report(self) -> Dict:
        return {
            "summary": " ".join(self.transcript_parts[-5:]) if self.transcript_parts else "Complaint submitted",
            "structuredData": self.extracted_data or {},
            "priorityScore": self.risk_score,
            "priorityLevel": "HIGH" if self.is_emergency else ("MODERATE" if self.risk_score > 40 else "INFORMATIONAL"),
            "isEmergency": self.is_emergency,
            "incidentType": self.extracted_data.get("incident_type", "General"),
        }

    def _detect_immediate_emergency(self, text: str) -> bool:
        lower = text.lower()
        return any(keyword in lower for keyword in RISK_KEYWORDS["emergency"])

    def _get_emergency_response(self) -> str:
        emergency_msgs = {
            "en": "🚨 EMERGENCY DETECTED. Please call 112 (Emergency) or 100 (Police) IMMEDIATELY. Your location has been noted. Stay on the line and I will guide you. Are you in immediate physical danger right now?",
            "hi": "🚨 आपात स्थिति। कृपया तुरंत 112 (आपात) या 100 (पुलिस) पर कॉल करें। आपकी लोकेशन नोट की गई है।",
            "ta": "🚨 அவசரநிலை. உடனடியாக 112 அல்லது 100 ஐ அழைக்கவும்.",
        }
        return emergency_msgs.get(self.language, emergency_msgs["en"])

    def _calculate_risk_score(self, text: str) -> None:
        lower = text.lower()
        score = 0
        for keyword in RISK_KEYWORDS["emergency"]:
            if keyword in lower:
                score += 30
        for keyword in RISK_KEYWORDS["high"]:
            if keyword in lower:
                score += 15
        for keyword in RISK_KEYWORDS["moderate"]:
            if keyword in lower:
                score += 5
        
        self.risk_score = min(100, self.risk_score + score)
        if self.risk_score >= 80:
            self.is_emergency = True

    def _update_missing_fields(self) -> None:
        self.missing_fields = [
            field for field in REQUIRED_FIELDS
            if not self.extracted_data.get(field)
        ]

    def _build_stage_prompt(self, stage: str) -> str:
        stage_prompts = {
            "OPEN_NARRATIVE": f"Ask the user to describe what happened in their own words. Be empathetic. Language: {self.language}",
            "STRUCTURED_EXTRACTION": f"Ask clarifying questions to extract: incident type, date, location. Language: {self.language}",
            "MISSING_DATA_LOOP": f"Ask about the next missing piece of information needed. Language: {self.language}",
            "THREAT_DETECTION": f"Gently ask if there were any weapons, threats, or ongoing danger involved. Language: {self.language}",
            "SUMMARY_GENERATION": f"Summarize what has been collected so far and ask for confirmation. Language: {self.language}",
            "USER_CONFIRMATION": f"Present the summary and ask the user to confirm accuracy. Language: {self.language}",
        }
        base = self.system_prompt.replace(f"Current Stage: {self.current_stage}", f"Current Stage: {stage}")
        return f"{base}\n\nTask: {stage_prompts.get(stage, '')}"

    def get_state(self) -> Dict:
        return {
            "session_id": self.session_id,
            "user_id": self.user_id,
            "language": self.language,
            "current_stage": self.current_stage,
            "conversation_history": self.conversation_history,
            "extracted_data": self.extracted_data,
            "transcript_parts": self.transcript_parts,
            "risk_score": self.risk_score,
            "is_emergency": self.is_emergency,
            "missing_fields": self.missing_fields,
            "followup_count": self.followup_count,
        }

    @classmethod
    def from_state(cls, state: Dict) -> "ComplaintAgent":
        agent = cls(
            session_id=state["session_id"],
            user_id=state["user_id"],
            language=state["language"],
        )
        agent.current_stage = state["current_stage"]
        agent.conversation_history = state["conversation_history"]
        agent.extracted_data = state["extracted_data"]
        agent.transcript_parts = state["transcript_parts"]
        agent.risk_score = state["risk_score"]
        agent.is_emergency = state["is_emergency"]
        agent.missing_fields = state["missing_fields"]
        agent.followup_count = state["followup_count"]
        return agent
