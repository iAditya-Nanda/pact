// Voice features (TTS & STT) are disabled.

export interface VoiceRecognitionHandlers {
  onStart?: () => void;
  onResult: (transcript: string, isFinal: boolean) => void;
  onError?: (error: string) => void;
  onEnd?: () => void;
}

export function isVoiceMuted(): boolean {
  return true;
}

export function setVoiceMuted(_muted: boolean): void {
  void _muted;
}

export function speakText(
  _text: string,
  _onStart?: () => void,
  onEnd?: () => void
): void {
  if (onEnd) onEnd();
}

export function stopSpeaking(): void {}

export function startListening(handlers: VoiceRecognitionHandlers): boolean {
  handlers.onEnd?.();
  return false;
}

export function stopListening(): void {}
