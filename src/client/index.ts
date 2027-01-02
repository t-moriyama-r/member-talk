/** 画面の中の動き。通信の方法は外から渡す(公開版は fetch、試作版は画面内のアプリ)。 */
export interface Net { post(url: string, body: FormData): Promise<Response>; get(url: string): Promise<Response>; go(url: string): void }

const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Blob>((ok, ng) => c.toBlob((b) => (b ? ok(b) : ng(new Error('画像を作れませんでした'))), 'image/jpeg', q));
async function jpegUnder(c: HTMLCanvasElement, max: number): Promise<Blob> {
  for (let q = 0.86; q > 0.2; q -= 0.12) { const b = await jpeg(c, q); if (b.size <= max) return b; }
  throw new Error('画像を小さくできませんでした');
}
const load = async (f: File) => { try { return await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch { throw new Error('この画像は開けませんでした。JPEGかPNGの画像でお試しください。'); } };

export function start(root: ParentNode, net: Net): () => void {
  const stops: (() => void)[] = [];
  const all = <T extends Element>(q: string) => [...root.querySelectorAll<T>(q)];

  // 取り消せない操作は、画面の中で確かめる
  for (const f of all<HTMLFormElement>('form[data-confirm], form:has([data-confirm])')) f.addEventListener('submit', (e) => {
    const ask = f.dataset.confirm ?? ((e as SubmitEvent).submitter as HTMLElement | null)?.dataset.confirm;
    if (f.dataset.ok || !ask) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const by = (e as SubmitEvent).submitter, d = document.createElement('dialog'), p = document.createElement('p'), row = document.createElement('div');
    p.textContent = ask;
    const b = (t: string, cls: string) => { const x = document.createElement('button'); x.type = 'button'; x.textContent = t; x.className = cls; row.appendChild(x); return x; };
    b('やめる', 'btn line').onclick = () => d.close();
    b('進む', 'btn').onclick = () => { f.dataset.ok = '1'; d.close(); f.requestSubmit(by as HTMLElement | null); delete f.dataset.ok; };
    d.appendChild(p); d.appendChild(row); f.parentElement!.insertBefore(d, f.nextSibling); d.onclose = () => d.remove(); d.showModal();
  }, true);

  const upload = (f: HTMLFormElement, url: string, make: () => Promise<FormData>) => {
    const btn = f.querySelector<HTMLButtonElement>('button:not([type=button])')!, err = f.querySelector<HTMLElement>('[data-error]')!;
    const fail = (t: string) => { err.textContent = t; err.hidden = false; };
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); e.stopImmediatePropagation(); btn.disabled = true; err.hidden = true;
      try {
        const r = await net.post(url, await make()), j = (await r.json()) as { to?: string; error?: string };
        if (j.to) return net.go(j.to);
        fail(j.error ?? '送れませんでした。');
      } catch (x) { fail(x instanceof Error && /[ぁ-ん]/.test(x.message) ? x.message : '送れませんでした。通信の状態を確かめてください。'); }
      btn.disabled = false;
    }, true);
    return { btn, fail };
  };

  // 年齢確認: 隠すところを塗りつぶしてから送る。元の画像はこの端末から出ない
  for (const f of all<HTMLFormElement>('form[data-mask]')) {
    const cv = f.querySelector('canvas')!, box = f.querySelector<HTMLElement>('.maskbox')!, g = cv.getContext('2d')!;
    let img: ImageBitmap | null = null, rects: number[][] = [], cur: number[] | null = null;
    const draw = () => { if (!img) return; g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height); g.fillStyle = '#000'; for (const r of cur ? [...rects, cur] : rects) g.fillRect(r[0]!, r[1]!, r[2]!, r[3]!); };
    const { btn, fail } = upload(f, f.dataset.mask!, async () => {
      if (!rects.length) throw new Error('氏名、住所、顔、番号を隠してから送ってください。');
      const d = new FormData(f); d.delete('doc_file'); d.set('image', await jpegUnder(cv, 600_000), 'a.jpg'); return d;
    });
    f.querySelector<HTMLInputElement>('input[type=file]')!.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
      try { img = await load(file); } catch (x) { return fail((x as Error).message); }
      const s = Math.min(1, 1400 / Math.max(img.width, img.height)); cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      rects = []; box.hidden = false; btn.disabled = false; draw();
    });
    const at = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height] as const; };
    cv.addEventListener('pointerdown', (e) => { const [x, y] = at(e); cur = [x, y, 0, 0]; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => { if (!cur) return; const [x, y] = at(e); cur[2] = x - cur[0]!; cur[3] = y - cur[1]!; draw(); });
    const end = () => { if (cur && Math.abs(cur[2]!) > 6 && Math.abs(cur[3]!) > 6) rects.push(cur); cur = null; draw(); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    f.querySelector('[data-undo]')!.addEventListener('click', () => { rects.pop(); draw(); });
  }

  // 写真: ぼかした写真もこの端末で作る。描き直すので、撮影場所などの情報は消える
  for (const f of all<HTMLFormElement>('form[data-photo]')) {
    const clear = f.querySelector<HTMLCanvasElement>('[data-clear]')!, blur = f.querySelector<HTMLCanvasElement>('[data-blur]')!, box = f.querySelector<HTMLElement>('.blurbox')!, level = f.querySelector<HTMLInputElement>('[name=level]')!;
    const { btn, fail } = upload(f, f.dataset.photo!, async () => { const d = new FormData(); d.set('level', level.value); d.set('clear', await jpegUnder(clear, 200_000), 'c.jpg'); d.set('blur', await jpegUnder(blur, 8_000), 'b.jpg'); return d; });
    const redraw = () => makeBlur(clear, blur, Number(level.value));
    f.querySelector<HTMLInputElement>('input[type=file]')!.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]; if (!file) return;
      try { cropSquare(await load(file), clear, 800); } catch (x) { return fail((x as Error).message); }
      box.hidden = false; btn.disabled = false; redraw();
    });
    level.addEventListener('input', redraw);
  }

  // メッセージ: 新着の確認は、画面を見ている間だけ1分ごと。10分操作がなければ止める
  for (const list of all<HTMLElement>('[data-chat]')) {
    const down = () => list.lastElementChild?.scrollIntoView({ block: 'end' });
    let busy = false, touched = Date.now();
    const check = async () => {
      if (busy || document.visibilityState !== 'visible' || !list.isConnected) return;
      busy = true; let again = false;
      try {
        const seq = [...list.querySelectorAll<HTMLElement>('[data-seq]')].at(-1)?.dataset.seq ?? '0', day = [...list.querySelectorAll<HTMLElement>('[data-day]')].at(-1)?.dataset.day ?? '';
        const r = await net.get(`${list.dataset.chat}?after=${seq}&day=${day}`);
        if (r.status === 200) { list.insertAdjacentHTML('beforeend', await r.text()); down(); again = r.headers.get('X-More') === '1'; }
      } catch { /* 次の回にもう一度 */ } finally { busy = false; }
      if (again) void check(); // 続きがあれば、すぐに読む
    };
    const seen = () => { touched = Date.now(); }, shown = () => { seen(); void check(); };
    const t = setInterval(() => { if (Date.now() - touched < 600_000) void check(); }, 60_000);
    document.addEventListener('visibilitychange', shown); document.addEventListener('pointerdown', seen); document.addEventListener('keydown', seen);
    stops.push(() => { clearInterval(t); document.removeEventListener('visibilitychange', shown); document.removeEventListener('pointerdown', seen); document.removeEventListener('keydown', seen); });
    if (!root.querySelector('[data-stay]')) requestAnimationFrame(down); // 「ふたりのペース」を開いたときは、上に出した表を見せたままにする
  }
  for (const t of all<HTMLTextAreaElement>('.composer textarea')) { const fit = () => { t.style.height = 'auto'; t.style.height = `${Math.min(140, t.scrollHeight + 2)}px`; }; t.addEventListener('input', fit); if (t.value) fit(); }
  return () => stops.forEach((s) => s());
}

export function cropSquare(img: ImageBitmap | HTMLImageElement, out: HTMLCanvasElement, size: number): void {
  const s = Math.min(img.width, img.height); out.width = out.height = Math.min(size, s);
  const g = out.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, out.width, out.height);
  g.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, out.width, out.height);
}
/** 一度小さくしてから引き伸ばす。元の細部はこの時点で失われるので、ぼかした写真から元には戻せない。 */
export function makeBlur(src: HTMLCanvasElement, out: HTMLCanvasElement, level: number): void {
  const n = [40, 26, 18, 13, 9][Math.min(5, Math.max(1, level)) - 1]!, size = 240;
  let from: HTMLCanvasElement = src;
  for (let w = Math.max(n, src.width >> 1); ; w = Math.max(n, w >> 1)) { const c = document.createElement('canvas'); c.width = c.height = w; c.getContext('2d')!.drawImage(from, 0, 0, w, w); from = c; if (w === n) break; }
  for (let w = n * 2; w < size; w *= 2) { const c = document.createElement('canvas'); c.width = c.height = w; const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(from, 0, 0, w, w); from = c; }
  out.width = out.height = size; const g = out.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(from, 0, 0, size, size);
}
