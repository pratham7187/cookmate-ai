#!/usr/bin/env python3
"""
Test script to check Whisper speech recognition metrics.
Usage: python test_whisper_metrics.py <audio_file>
Example: python test_whisper_metrics.py audio.webm
"""

import sys
import os
from faster_whisper import WhisperModel

def test_whisper_metrics(audio_file):
    """Test Whisper transcription and display avg_logprob, no_speech_prob"""
    
    # Check file exists
    if not os.path.exists(audio_file):
        print(f"❌ Error: File '{audio_file}' not found")
        sys.exit(1)
    
    print(f"📂 Audio file: {audio_file}")
    print(f"📏 File size: {os.path.getsize(audio_file) / 1024:.2f} KB")
    print()
    
    # Load model
    MODEL_SIZE = os.getenv("FW_MODEL", "small.en")
    DEVICE = os.getenv("FW_DEVICE", "cpu")
    
    print(f"🎯 Loading Whisper model: {MODEL_SIZE} on {DEVICE}...")
    model = WhisperModel(MODEL_SIZE, device=DEVICE)
    print("✅ Model loaded")
    print()
    
    # Transcribe
    print("🎤 Transcribing audio...")
    segments, info = model.transcribe(audio_file, beam_size=1, language='en')
    
    # Convert to list to iterate multiple times
    segments_list = list(segments)
    
    if not segments_list:
        print("❌ No speech detected in audio")
        return
    
    print("✅ Transcription complete")
    print()
    
    # Display results
    print("=" * 70)
    print("TRANSCRIPTION RESULTS")
    print("=" * 70)
    
    full_text = "".join(seg.text for seg in segments_list).strip()
    print(f"📝 Text: {full_text}")
    print()
    
    print("=" * 70)
    print("WHISPER METRICS PER SEGMENT")
    print("=" * 70)
    
    total_avg_logprob = 0
    total_no_speech_prob = 0
    
    for idx, seg in enumerate(segments_list, 1):
        print(f"\n[Segment {idx}]")
        print(f"  Text: {seg.text.strip()}")
        print(f"  Start: {seg.start:.2f}s | End: {seg.end:.2f}s")
        print(f"  Duration: {seg.end - seg.start:.2f}s")
        print(f"  ✔️  avg_logprob: {seg.avg_logprob:.6f}")
        print(f"  ⚠️  no_speech_prob: {seg.no_speech_prob:.6f}")
        
        total_avg_logprob += seg.avg_logprob
        total_no_speech_prob += seg.no_speech_prob
    
    print()
    print("=" * 70)
    print("OVERALL METRICS")
    print("=" * 70)
    
    avg_avg_logprob = total_avg_logprob / len(segments_list)
    avg_no_speech_prob = total_no_speech_prob / len(segments_list)
    
    print(f"📊 Average avg_logprob: {avg_avg_logprob:.6f}")
    print(f"📊 Average no_speech_prob: {avg_no_speech_prob:.6f}")
    print(f"📊 Total segments: {len(segments_list)}")
    
    print()
    print("=" * 70)
    print("CONFIDENCE INTERPRETATION")
    print("=" * 70)
    
    if avg_avg_logprob > -0.2:
        confidence = "🟢 HIGH CONFIDENCE"
    elif avg_avg_logprob > -0.5:
        confidence = "🟡 MEDIUM CONFIDENCE"
    else:
        confidence = "🔴 LOW CONFIDENCE"
    
    print(f"avg_logprob: {confidence}")
    print(f"  (Range: 0 to -1, higher is better)")
    print()
    
    if avg_no_speech_prob < 0.3:
        speech_present = "🟢 CLEAR SPEECH DETECTED"
    elif avg_no_speech_prob < 0.7:
        speech_present = "🟡 SPEECH DETECTED (some noise)"
    else:
        speech_present = "🔴 MOSTLY SILENCE/NOISE"
    
    print(f"no_speech_prob: {speech_present}")
    print(f"  (Range: 0 to 1, lower is better)")
    print()

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python test_whisper_metrics.py <audio_file>")
        print("\nExample:")
        print("  python test_whisper_metrics.py audio.webm")
        print("  python test_whisper_metrics.py recording.ogg")
        print("\nSupported formats: .wav, .mp3, .ogg, .webm, .m4a, etc.")
        sys.exit(1)
    
    audio_file = sys.argv[1]
    test_whisper_metrics(audio_file)
