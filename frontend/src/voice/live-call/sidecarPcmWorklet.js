// AudioWorklet. Runs off the main thread. Do not import application modules.
// Downsamples the microphone to 16 kHz mono PCM and posts 512-sample frames.

const FRAME_SAMPLES = 512;

class SidecarPcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = Number(options?.processorOptions?.targetRate) || 16000;
    this.step = sampleRate / requested;
    this.remainder = 0;
    this.accumulator = 0;
    this.count = 0;
    this.filled = 0;
    this.bytes = new ArrayBuffer(FRAME_SAMPLES * 2);
    this.view = new DataView(this.bytes);
  }

  emit(sample) {
    const clamped = Math.max(-1, Math.min(1, sample));
    this.view.setInt16(this.filled * 2, Math.round(clamped * 32767), true);
    this.filled += 1;
    if (this.filled < FRAME_SAMPLES) {
      return;
    }
    const payload = this.bytes;
    this.filled = 0;
    this.bytes = new ArrayBuffer(FRAME_SAMPLES * 2);
    this.view = new DataView(this.bytes);
    this.port.postMessage(payload, [payload]);
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || channel.length === 0) {
      return true;
    }
    for (let index = 0; index < channel.length; index += 1) {
      this.accumulator += channel[index];
      this.count += 1;
      this.remainder += 1;
      if (this.remainder < this.step) {
        continue;
      }
      this.emit(this.accumulator / this.count);
      this.remainder -= this.step;
      this.accumulator = 0;
      this.count = 0;
    }
    return true;
  }
}

registerProcessor("sidecar-pcm", SidecarPcmProcessor);
