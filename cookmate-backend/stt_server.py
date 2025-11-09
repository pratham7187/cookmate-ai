from fastapi import FastAPI, UploadFile, File
from faster_whisper import WhisperModel
import uvicorn, tempfile, os

app = FastAPI()

# Choose a size you can run: tiny, base, small, medium, large-v3
# default to English-optimized model as requested
MODEL_SIZE = os.getenv("FW_MODEL", "small.en")
DEVICE = os.getenv("FW_DEVICE", "cpu")  # use "cuda" if you have NVIDIA GPU
model = WhisperModel(MODEL_SIZE, device=DEVICE)

@app.post("/transcribe")
async def transcribe(audio: UploadFile = File(...)):
    # Save upload to a temp file with the right extension for container detection
    suffix = ".webm" if (audio.filename or "").lower().endswith(".webm") else ".ogg"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(await audio.read())
        path = tmp.name

    # Transcribe (force English for speed/accuracy)
    segments, info = model.transcribe(path, beam_size=1, language='en')
    text = "".join(seg.text for seg in segments).strip()

    # Cleanup
    try: os.remove(path)
    except: pass

    return {"text": text}

if __name__ == "__main__":
    uvicorn.run("stt_server:app", host="127.0.0.1", port=9000)
