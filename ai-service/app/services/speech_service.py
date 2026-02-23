import os
import logging
import asyncio
from typing import Optional

logger = logging.getLogger(__name__)

AZURE_SPEECH_KEY = os.getenv("AZURE_SPEECH_KEY")
AZURE_SPEECH_REGION = os.getenv("AZURE_SPEECH_REGION", "eastus2")

# Language to Azure Speech locale mapping
LANGUAGE_LOCALE_MAP = {
    "en": "en-IN",
    "hi": "hi-IN",
    "ta": "ta-IN",
    "te": "te-IN",
    "kn": "kn-IN",
    "mr": "mr-IN",
    "bn": "bn-IN",
    "gu": "gu-IN",
    "pa": "pa-IN",
    "ml": "ml-IN",
    "or": "or-IN",
}

# TTS voice map
TTS_VOICE_MAP = {
    "en": "en-IN-NeerjaNeural",
    "hi": "hi-IN-SwaraNeural",
    "ta": "ta-IN-PallaviNeural",
    "te": "te-IN-ShrutiNeural",
    "kn": "kn-IN-SapnaNeural",
    "mr": "mr-IN-AarohiNeural",
    "bn": "bn-IN-BashkarNeural",
    "gu": "gu-IN-DhwaniNeural",
}


class SpeechService:
    def __init__(self):
        self.key = AZURE_SPEECH_KEY
        self.region = AZURE_SPEECH_REGION
        self._sdk_available = self._check_sdk()

    def _check_sdk(self) -> bool:
        try:
            import azure.cognitiveservices.speech as speechsdk
            return True
        except ImportError:
            logger.warning("Azure Speech SDK not available. Voice features will be limited.")
            return False

    async def transcribe(self, audio_bytes: bytes, language: str = "en") -> Optional[str]:
        """Convert audio bytes to text using Azure Speech STT."""
        if not self._sdk_available or not self.key:
            logger.warning("Speech SDK unavailable, returning None for transcription")
            return None
        
        try:
            import azure.cognitiveservices.speech as speechsdk
            import tempfile
            import os
            
            locale = LANGUAGE_LOCALE_MAP.get(language, "en-IN")
            
            speech_config = speechsdk.SpeechConfig(
                subscription=self.key,
                region=self.region,
            )
            speech_config.speech_recognition_language = locale
            
            # Write audio to temp file
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                tmp.write(audio_bytes)
                tmp_path = tmp.name
            
            try:
                audio_config = speechsdk.audio.AudioConfig(filename=tmp_path)
                recognizer = speechsdk.SpeechRecognizer(
                    speech_config=speech_config,
                    audio_config=audio_config,
                )
                
                result = recognizer.recognize_once_async().get()
                
                if result.reason == speechsdk.ResultReason.RecognizedSpeech:
                    return result.text
                else:
                    logger.warning(f"STT failed: {result.reason}")
                    return None
            finally:
                os.unlink(tmp_path)
                
        except Exception as e:
            logger.error(f"STT error: {e}")
            return None

    async def synthesize(self, text: str, language: str = "en") -> Optional[bytes]:
        """Convert text to speech using Azure TTS."""
        if not self._sdk_available or not self.key:
            return None
        
        try:
            import azure.cognitiveservices.speech as speechsdk
            import tempfile
            import os
            
            voice = TTS_VOICE_MAP.get(language, "en-IN-NeerjaNeural")
            
            speech_config = speechsdk.SpeechConfig(
                subscription=self.key,
                region=self.region,
            )
            speech_config.speech_synthesis_voice_name = voice
            
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                tmp_path = tmp.name
            
            try:
                audio_config = speechsdk.audio.AudioOutputConfig(filename=tmp_path)
                synthesizer = speechsdk.SpeechSynthesizer(
                    speech_config=speech_config,
                    audio_config=audio_config,
                )
                
                result = synthesizer.speak_text_async(text).get()
                
                if result.reason == speechsdk.ResultReason.SynthesizingAudioCompleted:
                    with open(tmp_path, "rb") as f:
                        return f.read()
                else:
                    logger.warning(f"TTS failed: {result.reason}")
                    return None
            finally:
                if os.path.exists(tmp_path):
                    os.unlink(tmp_path)
                    
        except Exception as e:
            logger.error(f"TTS error: {e}")
            return None
