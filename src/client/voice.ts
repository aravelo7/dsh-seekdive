type Speech = { transcribe(request: { audioBase64: string }, signal: AbortSignal): Promise<any> }
export type SpeechSource = () => Speech | undefined

export async function fillDraft(speech: Speech, audioBase64: string, signal: AbortSignal, fill: (text: string) => void) {
  const result = await speech.transcribe({ audioBase64 }, signal)
  signal.throwIfAborted()
  if (!result.ok || !result.value.text?.trim()) throw Error()
  fill(result.value.text)
}

// The rc.3 speech endpoint only accepts canonical mono 16 kHz PCM16 WAV.
export async function record(signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  const stop = () => stream.getTracks().forEach(t => t.stop())
  try {
    signal.throwIfAborted()
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    await new Promise<void>((resolve,reject) => {
      const finish = () => { if (recorder.state === 'recording') recorder.stop() }
      recorder.ondataavailable = e => chunks.push(e.data)
      recorder.start()
      const timer = setTimeout(finish,6000)
      signal.addEventListener('abort',finish,{once:true})
      recorder.onerror = reject
      recorder.onstop = () => { clearTimeout(timer); signal.removeEventListener('abort',finish); resolve() }
    })
    stop()
    signal.throwIfAborted()
    const decoded = await new OfflineAudioContext(1,1,16000).decodeAudioData(await new Blob(chunks).arrayBuffer())
    const pcm = decoded.getChannelData(0)
    const bytes = new Uint8Array(44 + pcm.length * 2)
    const v = new DataView(bytes.buffer)
    bytes.set(new TextEncoder().encode('RIFF    WAVEfmt                 ' + '    data'))
    for (const [at,n] of [[4,bytes.length-8],[16,16],[24,16000],[28,32000],[40,bytes.length-44]]) v.setUint32(at,n,true)
    for (const [at,n] of [[20,1],[22,1],[32,2],[34,16]]) v.setUint16(at,n,true)
    pcm.forEach((x,i) => v.setInt16(44+2*i,32767*Math.min(1,Math.max(-1,x)),true))
    let data = ''
    for (const b of bytes) data += String.fromCharCode(b)
    return btoa(data)
  } finally { stop() }
}