/** Pure media metadata helpers shared by the UI and unit tests. */

export function parseFraction(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const s = String(value ?? '').trim();
  if (!s) return null;
  if (!s.includes('/')) { const n = Number(s); return Number.isFinite(n) ? n : null; }
  const [a, b] = s.split('/').map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return a / b;
}

export function friendlyContainer(formatName) {
  const s = String(formatName || '').toLowerCase();
  if (s.includes('mp4') || s.includes('mov')) return 'MP4 / MOV family';
  if (s.includes('webm') || s.includes('matroska')) return 'WebM / Matroska';
  if (s.includes('mp3')) return 'MP3';
  if (s.includes('wav')) return 'WAV';
  if (s.includes('ogg')) return 'Ogg';
  if (s.includes('flac')) return 'FLAC';
  return s || 'unknown';
}

export function normalizeProbe(probe, sizeFallback = null) {
  if (!probe || typeof probe !== 'object') throw new Error('FFprobe returned no metadata.');
  const format = probe.format || {};
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && !String(s.disposition?.attached_pic || 0).match(/^1$/)) || streams.find((s) => s.codec_type === 'video') || null;
  const audioStream = streams.find((s) => s.codec_type === 'audio') || null;
  const durationRaw = Number(format.duration);
  const durationSec = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null;
  const sizeBytes = Number(format.size) > 0 ? Number(format.size) : (sizeFallback != null ? Number(sizeFallback) : null);
  const fps = videoStream ? (parseFraction(videoStream.avg_frame_rate) || parseFraction(videoStream.r_frame_rate) || null) : null;
  const bitrateBps = sizeBytes && durationSec ? Math.round((sizeBytes * 8) / durationSec) : (Number(format.bit_rate) > 0 ? Number(format.bit_rate) : null);
  return {
    container: friendlyContainer(format.format_name),
    formatName: String(format.format_name || ''),
    durationSec,
    sizeBytes,
    bitrateBps,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    video: videoStream ? {
      codec: String(videoStream.codec_name || 'unknown'),
      profile: videoStream.profile ? String(videoStream.profile) : null,
      width: Number(videoStream.width) || null,
      height: Number(videoStream.height) || null,
      fps,
      pixelFormat: videoStream.pix_fmt ? String(videoStream.pix_fmt) : null,
      bitsPerSecond: Number(videoStream.bit_rate) > 0 ? Number(videoStream.bit_rate) : null,
    } : null,
    audio: audioStream ? {
      codec: String(audioStream.codec_name || 'unknown'),
      channels: Number(audioStream.channels) || null,
      channelLayout: audioStream.channel_layout ? String(audioStream.channel_layout) : null,
      sampleRate: Number(audioStream.sample_rate) || null,
      bitsPerSecond: Number(audioStream.bit_rate) > 0 ? Number(audioStream.bit_rate) : null,
    } : null,
  };
}

export function formatCodecLabel(codec) {
  const map = {
    h264: 'H.264 / AVC', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', aac: 'AAC', opus: 'Opus', mp3: 'MP3', vorbis: 'Vorbis',
    pcm_s16le: '16-bit PCM', pcm_s16be: '16-bit PCM', flac: 'FLAC', hevc: 'H.265 / HEVC', mjpeg: 'Motion JPEG',
    h265: 'H.265 / HEVC', theora: 'Theora', libvpx: 'VP8', unknown: 'unknown',
  };
  return map[String(codec || '').toLowerCase()] || String(codec || 'unknown');
}

export function formatBitrate(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export function parseContentRangeOrType(name) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  const map = {
    mp4: ['video', 'video/mp4'], m4v: ['video', 'video/mp4'], mov: ['video', 'video/quicktime'],
    webm: ['video', 'video/webm'], mkv: ['video', 'video/x-matroska'],
    mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], ogg: ['audio', 'audio/ogg'], oga: ['audio', 'audio/ogg'],
    opus: ['audio', 'audio/ogg'], flac: ['audio', 'audio/flac'],
  };
  return map[ext] || ['unknown', 'application/octet-stream'];
}

/** Group probe streams into an inspector-friendly ordered list. */
export function probeSummaryRows(info) {
  const rows = [
    ['Container', info.container, 'Reported by local FFprobe'],
    ['Duration', info.durationSec != null ? `${info.durationSec.toFixed(3)} s` : 'unavailable', 'Reported by FFprobe / demuxer'],
    ['File size', info.sizeBytes != null ? String(info.sizeBytes) : 'unavailable', 'Measured from local file bytes'],
    ['Overall bitrate', formatBitrate(info.bitrateBps), 'Computed: file size × 8 ÷ duration'],
  ];
  if (info.video) {
    rows.push(
      ['Video codec', formatCodecLabel(info.video.codec), 'Reported by FFprobe'],
      ['Dimensions', info.video.width && info.video.height ? `${info.video.width} × ${info.video.height}` : 'unavailable', 'Reported by FFprobe'],
      ['Frame rate', info.video.fps != null ? `${info.video.fps.toFixed(3)} fps` : 'variable / unavailable', 'Reported by FFprobe (average frame rate)'],
      ['Video bitrate', formatBitrate(info.video.bitsPerSecond), 'Reported by FFprobe when present'],
    );
  }
  if (info.audio) {
    rows.push(
      ['Audio codec', formatCodecLabel(info.audio.codec), 'Reported by FFprobe'],
      ['Channels', info.audio.channels ? `${info.audio.channels}${info.audio.channelLayout ? ` · ${info.audio.channelLayout}` : ''}` : 'unavailable', 'Reported by FFprobe'],
      ['Sample rate', info.audio.sampleRate ? `${info.audio.sampleRate} Hz` : 'unavailable', 'Reported by FFprobe'],
    );
  }
  return rows;
}
