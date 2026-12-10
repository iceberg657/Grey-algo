class AudioInputProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // 2048 samples at 16000Hz is exactly 128ms - optimal for Gemini 3.8 Live speech without flooding the main thread
    this.targetSampleRate = 16000;
    this.sourceSampleRate = typeof sampleRate !== 'undefined' ? sampleRate : 16000;
    this.ratio = this.sourceSampleRate / this.targetSampleRate;
    this.bufferSize = 2048;
    this.buffer = new Int16Array(this.bufferSize);
    this.bufferIndex = 0;
    this.resamplePhase = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const channelData = input[0]; // Process only the first channel
      
      if (channelData && channelData.length > 0) {
        if (Math.abs(this.ratio - 1.0) < 0.05) {
          // Native 16kHz audio
          for (let i = 0; i < channelData.length; i++) {
            const s = Math.max(-1, Math.min(1, channelData[i]));
            this.buffer[this.bufferIndex++] = s < 0 ? s * 0x8000 : s * 0x7FFF;
            
            if (this.bufferIndex >= this.bufferSize) {
              const chunk = new Int16Array(this.buffer);
              this.port.postMessage(chunk, [chunk.buffer]);
              this.buffer = new Int16Array(this.bufferSize);
              this.bufferIndex = 0;
            }
          }
        } else {
          // Downsample hardware rate (44.1kHz / 48kHz on mobile Safari/Android) to 16kHz
          while (this.resamplePhase < channelData.length) {
            const index = Math.floor(this.resamplePhase);
            const nextIndex = Math.min(index + 1, channelData.length - 1);
            const fraction = this.resamplePhase - index;
            const sample = channelData[index] * (1 - fraction) + channelData[nextIndex] * fraction;
            const s = Math.max(-1, Math.min(1, sample));
            this.buffer[this.bufferIndex++] = s < 0 ? s * 0x8000 : s * 0x7FFF;

            if (this.bufferIndex >= this.bufferSize) {
              const chunk = new Int16Array(this.buffer);
              this.port.postMessage(chunk, [chunk.buffer]);
              this.buffer = new Int16Array(this.bufferSize);
              this.bufferIndex = 0;
            }
            this.resamplePhase += this.ratio;
          }
          this.resamplePhase -= channelData.length;
        }
      }
    }
    
    // Keep processor alive
    return true;
  }
}

registerProcessor('audio-input-processor', AudioInputProcessor);
