'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Camera, Upload, Plus, ReceiptText, Archive, Settings, LogOut, ArrowRight, ArrowLeft, Check, Download, Trash2, Pencil, FileText, X, WifiOff, RefreshCw, FolderOpen, ShieldCheck, LoaderCircle, Smartphone } from 'lucide-react';
import { amountText, categories, currencies, foreignCurrencies, money, type InboxDocument, type Receipt, type Report, type Snapshot } from '@/lib/receipts';

type Tab = 'scan' | 'draft' | 'reports' | 'settings';
type Editor = { id: string; vendor: string; date: string; amount: string; currency: string; category: string; summary: string; document_id: string | null; mime: string; editing: boolean };
type QueueSource = { file: File; document?: never } | { file?: never; document: InboxDocument };
type QueueItem = { id: string } & QueueSource & (
  | { status: 'queued' | 'scanning' }
  | { status: 'ready'; editor: Editor; warning?: string }
  | { status: 'failed'; error: string }
);
type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };
const blank = (): Editor => ({ id: crypto.randomUUID(), vendor: '', date: '', amount: '', currency: 'INR', category: '', summary: '', document_id: null, mime: '', editing: false });
const nav = [{ id: 'scan', label: 'Scan', icon: Camera }, { id: 'draft', label: 'Draft', icon: ReceiptText }, { id: 'reports', label: 'Reports', icon: Archive }, { id: 'settings', label: 'Settings', icon: Settings }] as const;

export default function App() {
  const [data, setData] = useState<Snapshot | null>(null), [loading, setLoading] = useState(true), [authRequired, setAuthRequired] = useState(false);
  const [tab, setTab] = useState<Tab>('scan'), [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [online, setOnline] = useState(true);
  // shortcut: the queue lives in this window, persist it if scans need to survive reloads.
  const [editor, setEditor] = useState<Editor | null>(null), [queue, setQueue] = useState<QueueItem[]>([]);
  const [selectedReport, setSelectedReport] = useState<string | null>(null), [reportName, setReportName] = useState(''), [closing, setClosing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'Receipt' | 'Report'; id: string; name: string } | null>(null);
  const [install, setInstall] = useState<InstallEvent | null>(null), [installed, setInstalled] = useState(false);
  const [dragging, setDragging] = useState(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const camera = useRef<HTMLInputElement>(null), upload = useRef<HTMLInputElement>(null), lock = useRef(false), reportRequest = useRef('');
  const scanRequest = useRef<AbortController | null>(null);
  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'forgotPassword' | 'resetPassword'>('login'), [token, setToken] = useState('');

  useEffect(() => { if (confirmDelete) deleteDialog.current?.showModal(); }, [confirmDelete]);

  useEffect(() => {
    if (!editor && !queue.length && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [editor, queue.length, busy]);

  async function load() {
    try {
      const response = await fetch('/api/action', { cache: 'no-store' });
      if (response.status === 401) { setAuthRequired(true); return; }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (data && data.user.email !== result.user.email) clearUnsaved();
      setData(result); setAuthRequired(false);
    }
    catch { setError('Could not load Billkeeper. Check your connection and retry.'); }
    finally { setLoading(false); }
  }
  useEffect(() => {
    if (!new URLSearchParams(location.hash.slice(1)).has('reset-password')) void load(); else setLoading(false);
    setOnline(navigator.onLine); setInstalled(window.matchMedia('(display-mode: standalone)').matches);
    const params = new URLSearchParams(location.hash.slice(1)); const reset = params.get('reset-password');
    if (reset) { setToken(reset); setAuthMode('resetPassword'); setAuthRequired(true); history.replaceState(null, '', location.pathname); }
    const on = () => setOnline(true), off = () => setOnline(false), prompt = (event: Event) => { event.preventDefault(); setInstall(event as InstallEvent); }, done = () => { setInstalled(true); setInstall(null); };
    window.addEventListener('online', on); window.addEventListener('offline', off); window.addEventListener('beforeinstallprompt', prompt); window.addEventListener('appinstalled', done);
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => setNotice('Offline support could not start. You can continue online.'));
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); window.removeEventListener('beforeinstallprompt', prompt); window.removeEventListener('appinstalled', done); };
    // Initial session and browser capabilities are read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!online || authRequired || !data || scanRequest.current) return;
    const item = queue.find(item => item.status === 'queued');
    if (!item) return;

    const request = new AbortController();
    scanRequest.current = request;
    const update = (next: QueueItem) => setQueue(current => current.map(row => row.id === item.id ? next : row));
    update({ ...item, status: 'scanning' });
    void (async () => {
      try {
        if (item.file && item.file.size > 10 * 1024 * 1024) throw new Error('Choose a document up to 10 MB.');
        const form = new FormData();
        if (item.file) form.set('file', item.file);
        else form.set('document_id', item.document.id);
        const response = await fetch('/api/scan', { method: 'POST', body: form, signal: request.signal });
        const result = await response.json();
        if (request.signal.aborted) return;
        if (response.status === 401) setAuthRequired(true);
        if (!response.ok) throw new Error(result.error || 'Upload failed. Retry with the selected file.');
        update({
          ...item,
          status: 'ready',
          editor: { ...blank(), ...result.fields, id: item.id, document_id: result.document_id, mime: item.file ? item.file.type : item.document.mime },
          warning: result.warning,
        });
      } catch (cause) {
        if (!request.signal.aborted) update({ ...item, status: 'failed', error: cause instanceof Error ? cause.message : 'Upload failed. Please retry.' });
      } finally {
        if (scanRequest.current === request) scanRequest.current = null;
      }
    })();
  }, [authRequired, data, online, queue]);

  function clearUnsaved() {
    scanRequest.current?.abort();
    scanRequest.current = null;
    setQueue([]); setEditor(null);
  }

  async function action(body: Record<string, unknown>) {
    const response = await fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (response.status === 401 && !['login','signup'].includes(String(body.action))) setAuthRequired(true);
    if (!response.ok) throw new Error(result.error || 'Could not complete this change.');
    if (result.receipts) setData(result);
    return result;
  }
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Something went wrong. Please retry.'); }
    finally { lock.current = false; setBusy(false); }
  }
  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const fields = new FormData(event.currentTarget);
    await run(async () => {
      const result = await action({ action: authMode, email: fields.get('email'), password: fields.get('password'), token });
      if (authMode === 'forgotPassword') { setNotice(result.message); return; }
      if (authMode === 'resetPassword') { setAuthMode('login'); setToken(''); setNotice('Password updated. Sign in with your new password.'); return; }
      await load();
    });
  }
  async function signOut() {
    await run(async () => {
      await action({ action: 'logout' });
      clearUnsaved(); setData(null); setAuthRequired(true);
    });
  }
  function choose(files: FileList | null) {
    if (!files?.length) return;
    const added = Array.from(files, (file): QueueItem => ({ id: crypto.randomUUID(), file, status: 'queued' }));
    setQueue(current => [...current, ...added]);
  }
  function removeFromQueue(id: string) { setQueue(current => current.filter(item => item.id !== id)); }
  function retryScan(item: QueueItem) {
    setQueue(current => current.map(row => row.id === item.id ? { ...item, status: 'queued' } : row));
  }
  function exitReview() {
    if (editor) setQueue(current => current.map(item => item.id === editor.id && item.status === 'ready' ? { ...item, editor } : item));
    setEditor(null); setError(''); setNotice('');
  }
  function field(key: keyof Editor, value: string) { setEditor(current => current ? { ...current, [key]: value } : null); }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!editor) return;
    await run(async () => {
      await action({ action: 'saveReceipt', ...editor });
      removeFromQueue(editor.id);
      setEditor(null); setNotice('Receipt saved to your draft.');
      if (!queue.some(item => item.id !== editor.id)) setTab('draft');
    });
  }
  function edit(receipt: Receipt) {
    if (busy) return;
    exitReview();
    setEditor({ ...blank(), ...receipt, amount: amountText(receipt.amount_minor, receipt.currency), mime: receipt.document_mime || '', editing: true });
    setTab('scan');
  }
  async function installApp() { if (!install) return; await install.prompt(); await install.userChoice; setInstall(null); }
  const drafts = data?.receipts.filter(r => !r.report_id) || [], total = drafts.reduce((sum, r) => sum + r.inr_minor, 0);
  const report = data?.reports.find(r => r.id === selectedReport), reportRows = data?.receipts.filter(r => r.report_id === selectedReport) || [];
  const editorRate = editor ? data?.receipts.find(r => r.id === editor.id && r.currency === editor.currency)?.rate_micros ?? data?.currencyCache.rates.find(r => r.currency === editor.currency)?.rate_micros : undefined;
  const rateFetchedAt = data?.currencyCache.rates[0]?.fetched_at;
  const reviewing = queue.find(item => item.id === editor?.id && item.status === 'ready');
  const ready = queue.filter(item => item.status === 'ready').length;
  const pending = queue.filter(item => item.status === 'scanning' || item.status === 'queued').length;
  const navigation = <>{nav.map(item => <button key={item.id} className={tab === item.id ? 'nav-item active' : 'nav-item'} aria-current={tab === item.id ? 'page' : undefined} onClick={() => { setTab(item.id); setError(''); setNotice(''); }}><item.icon size={20}/><span>{item.label}</span>{item.id === 'draft' && drafts.length > 0 && <small>{drafts.length}</small>}{item.id === 'scan' && queue.length > 0 && <small aria-label={`${queue.length} queued`}>{queue.length}</small>}</button>)}</>;
  const messages = <>{!online && <div className="banner warning" role="status"><WifiOff size={18}/>You’re offline. Keep this window open; scanning and saving need a connection.</div>}{error && <div className="banner error" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={18}/></button></div>}{notice && <div className="banner" role="status">{notice}</div>}</>;
  function receiptList(rows: Receipt[], locked = false) {
    return <div className="receipt-list"><div className="list-head"><span>Merchant / receipt</span><span>Date & category</span><span>Amount</span><span>Actions</span></div>{rows.map(r => <article className="receipt-row" key={r.id}>
      <div className="merchant"><span className="receipt-glyph"><ReceiptText size={20}/></span><div><strong>{r.vendor}</strong><p>{r.summary || 'No item summary'}</p></div></div>
      <div className="receipt-meta"><time dateTime={r.date}>{new Date(`${r.date}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</time><span className="tag">{r.category}</span></div>
      <div className="receipt-amount"><strong>{money(r.inr_minor)}</strong>{r.currency !== 'INR' && <small>{money(r.amount_minor, r.currency)} · ₹{r.rate_micros / 1e6}/unit</small>}</div>
      <div className="row-actions">{r.document_id && <a className="icon-button" href={`/api/documents/${r.document_id}`} target="_blank" rel="noreferrer" aria-label={`View document for ${r.vendor}`}><FileText size={18}/></a>}{!locked && <><button className="icon-button" aria-label={`Edit ${r.vendor}`} disabled={busy} onClick={() => edit(r)}><Pencil size={17}/></button><button className="icon-button danger" aria-label={`Delete ${r.vendor}`} disabled={busy} onClick={() => setConfirmDelete({ kind: 'Receipt', id: r.id, name: r.vendor })}><Trash2 size={17}/></button></>}</div>
    </article>)}</div>;
  }
  if (loading) return <main className="loading"><LoaderCircle className="spin"/><p>Opening your receipt book…</p></main>;
  if (authRequired || !data) return <main className="auth-shell"><div className="auth-story"><a className="brand" href="/"><img src="/icon.svg" alt=""/>billkeeper<span>✳</span></a><div><span className="eyebrow">A LITTLE LESS PAPERWORK</span><h1>Every receipt.<br/>A little more<br/><em>in order.</em></h1><p>From a quick photo to a finished expense report. Your receipts, together and ready when you need them.</p></div><small>CAPTURE · REVIEW · REPORT</small></div><div className="auth-panel"><div className="auth-form"><span className="eyebrow">YOUR RECEIPT BOOK</span><h2>{authMode === 'signup' ? 'Make yourself at home.' : authMode === 'forgotPassword' ? 'Get back in.' : authMode === 'resetPassword' ? 'A fresh password.' : 'Welcome back.'}</h2><p>{authMode === 'signup' ? 'Create your private Billkeeper account.' : authMode === 'forgotPassword' ? 'We’ll email a link to reset your password.' : authMode === 'resetPassword' ? 'Choose a password of at least 10 characters.' : 'Sign in to pick up where you left off.'}</p>{messages}<form onSubmit={authenticate}>{authMode !== 'resetPassword' && <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={254} placeholder="you@company.com"/></label>}{authMode !== 'forgotPassword' && <label>Password<input name="password" type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} required minLength={10} maxLength={128} placeholder="At least 10 characters"/></label>}<button className="button primary full" disabled={busy || !online}>{busy ? <LoaderCircle className="spin" size={18}/> : authMode === 'login' ? 'Sign in' : authMode === 'signup' ? 'Create account' : authMode === 'forgotPassword' ? 'Send reset link' : 'Update password'}<ArrowRight size={18}/></button></form><div className="auth-links"><button onClick={() => { setAuthMode(authMode === 'login' ? 'signup' : 'login'); setError(''); setNotice(''); }}>{authMode === 'login' ? 'New here? Create an account' : 'Back to sign in'}</button>{authMode === 'login' && <button onClick={() => { setAuthMode('forgotPassword'); setError(''); }}>Forgot password?</button>}</div>{!authRequired && <button className="button secondary" onClick={() => void load()}>Retry loading</button>}<p className="privacy-note"><ShieldCheck size={16}/>Private receipts. A calmer way to keep track.</p></div></div></main>;
  return <div className="app-shell"><aside className="sidebar"><a className="brand" href="/"><img src="/icon.svg" alt=""/>billkeeper<span>✳</span></a><p className="nav-label">YOUR WORKSPACE</p><nav aria-label="Main navigation">{navigation}</nav><div className="sidebar-foot"><div className="sidebar-note"><ReceiptText size={30}/><p>A place for<br/>every little bill.</p><small>Keep the paper trail simple.</small></div><div className="profile"><span>{data.user.email[0].toUpperCase()}</span><div><strong>{data.user.email}</strong><small>Personal workspace</small></div><button className="icon-button" aria-label="Sign out" disabled={busy} onClick={() => void signOut()}><LogOut size={18}/></button></div></div></aside>
    <div className="main"><header className="topbar"><span>BILLKEEPER <b>/</b> {tab === 'scan' ? 'CAPTURE' : tab.toUpperCase()}</span><span className="connection"><i className={online ? '' : 'offline'}/>{online ? 'Ready when you are' : 'Offline'}</span></header><main className="page-content">{messages}
      {tab === 'scan' && <><div className="page-heading"><div><span className="eyebrow">LESS PAPER. MORE ORDER.</span><h1 id="scan-heading" tabIndex={-1}>{editor ? editor.editing ? 'A little correction.' : 'Check the details.' : 'Keep the receipt.'}</h1><p>{editor ? 'A quick check now makes reporting easier later.' : 'Snap it, check it, and get on with your day.'}</p></div></div>
      {editor ? <section className={`review-layout${!editor.document_id ? ' manual-review' : ''}`}>
        <div className="document-panel">
          <div className="section-caption"><FileText size={17}/>{reviewing?.file?.name || reviewing?.document?.name || (editor.document_id ? 'Original receipt' : 'Manual entry')}</div>
          {editor.document_id ? editor.mime.startsWith('image/') ?
            <img className="document-preview" src={`/api/documents/${editor.document_id}`} alt="Receipt to verify"/> :
            <div className="document-placeholder"><FileText size={60}/><a className="button secondary" href={`/api/documents/${editor.document_id}`} target="_blank" rel="noreferrer">Open document<ArrowRight size={16}/></a></div> :
            <div className="document-placeholder"><ReceiptText size={70}/><h3>No paper? No problem.</h3><p>Enter the details from your receipt.</p></div>}
        </div>
      <form className="review-form paper" onSubmit={save}><div className="section-title"><span className="eyebrow">{editor.editing ? 'EDIT RECEIPT' : 'RECEIPT REVIEW'}</span></div>
        {reviewing?.status === 'ready' && reviewing.warning && <div className="banner warning" role="status">{reviewing.warning}</div>}
        <fieldset disabled={busy}><label>Merchant<input value={editor.vendor} onChange={e => field('vendor', e.target.value)} required maxLength={160} autoFocus={!reviewing} placeholder="Who’s the receipt from?"/></label><div className="form-grid"><label>Receipt date<input type="date" value={editor.date} onChange={e => field('date', e.target.value)} required/></label><label>Category<select value={editor.category} onChange={e => field('category', e.target.value)} required><option value="">Choose category</option>{categories.map(c => <option key={c}>{c}</option>)}</select></label><label>Original amount<input inputMode="decimal" value={editor.amount} onChange={e => field('amount', e.target.value)} required placeholder="0.00"/></label><label>Currency<select value={editor.currency} onChange={e => field('currency', e.target.value)} required><option value="">Choose currency</option>{currencies.map(c => <option key={c}>{c}</option>)}</select></label></div>{editor.currency !== 'INR' && <div className="exchange-note"><strong>{editorRate ? `1 ${editor.currency} = ₹${(editorRate / 1e6).toFixed(6)}` : 'Exchange rate unavailable'}</strong><p>{editor.editing && data.receipts.some(r => r.id === editor.id && r.currency === editor.currency) ? 'Keeping the rate saved with this receipt.' : editorRate ? `Using the cached rate${data.currencyCache.stale ? ' (last refresh is overdue)' : ''}. The rate is fixed when you save.` : 'Currency rates have not been fetched yet. Check Settings; INR receipts can still be saved.'}</p></div>}<label>Items / note<textarea value={editor.summary} onChange={e => field('summary', e.target.value)} maxLength={2000} rows={3} placeholder="What was this for?"/></label><div className="form-footer"><button className="button primary" disabled={!online || busy}><Check size={18}/>{busy ? 'Working…' : 'Save to draft'}</button><button type="button" className="button secondary" onClick={exitReview}>{reviewing ? 'Back to queue' : 'Cancel'}</button></div>
        {reviewing?.status === 'ready' && reviewing.warning && data.scanning && <button className="text-button" type="button" disabled={!online} onClick={() => { retryScan(reviewing); setEditor(null); setError(''); }}>Retry AI scan</button>}
        </fieldset></form></section>
      : <><section className={`capture-layout${queue.length ? ' capture-compact' : ''}`}><div className="capture-card"><span className="step-label">01 / CAPTURE</span><div className="receipt-illustration" aria-hidden="true"><span>THE LITTLE THINGS</span><ReceiptText size={64} strokeWidth={1.1}/><i/><i/><b>WORTH KEEPING.</b></div><h2>Paper to pixels.</h2><p>Keep taking photos while your receipts are scanned.</p><button className="button primary" disabled={!online || busy} onClick={() => camera.current?.click()}><Camera size={19}/>Take a photo<ArrowRight size={18}/></button></div><div className={`upload-card paper${dragging && online && !busy ? ' dragging' : ''}`} onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = online && !busy ? 'copy' : 'none'; if (event.dataTransfer.types.includes('Files')) setDragging(true); }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }} onDrop={event => { event.preventDefault(); setDragging(false); if (online && !busy) choose(event.dataTransfer.files); }}><span className="step-label">OR / UPLOAD</span><Upload size={36} strokeWidth={1.4}/><h2>Already digital?</h2><p>Drop receipts or PDF invoices here, or choose files from your device.</p><button className="button secondary" disabled={!online || busy} onClick={() => upload.current?.click()}><FolderOpen size={18}/>Choose files</button><small>JPEG, PNG, WebP or PDF · up to 10 MB each</small></div></section>
      {(data.emailInbox.address || data.emailInbox.documents.length > 0) && <section className="scan-queue paper" aria-labelledby="email-heading">
        <div className="queue-heading">
          <div><h2 id="email-heading">Emailed bills</h2>{data.emailInbox.address && <p>Forward bills with attachments to <strong>{data.emailInbox.address}</strong>.</p>}</div>
          <button className="button secondary" disabled={busy || !online} onClick={() => void run(load)}><RefreshCw size={16}/>Refresh list</button>
        </div>
        <ul>{data.emailInbox.documents.filter(document => !queue.some(item => item.document?.id === document.id)).map(document => <li key={document.id} className="queue-row">
          <span className="queue-icon" aria-hidden="true"><FileText size={18}/></span><div className="queue-details"><strong>{document.name}</strong></div>
          <button className="button secondary queue-action" disabled={busy || !online} onClick={() => setQueue(current => [...current, { id: crypto.randomUUID(), document, status: 'queued' }])}>Queue for review</button>
          <button className="icon-button" disabled={busy || !online} aria-label={`Dismiss ${document.name}`} onClick={() => void run(async () => { await action({ action: 'dismissEmailDocument', id: document.id }); })}><X size={17}/></button>
        </li>)}</ul>
      </section>}
      {queue.length > 0 && <section className="scan-queue paper" aria-labelledby="queue-heading">
        <div className="queue-heading">
          <h2 id="queue-heading">Scan queue</h2>
          <p role="status">{[pending > 0 && `${pending} pending`, ready > 0 && `${ready} ready`, queue.length > pending + ready && `${queue.length - pending - ready} failed`].filter(Boolean).join(' · ')}</p>
        </div>
        <ul>{queue.map(item => {
          const vendor = item.status === 'ready' && item.editor.vendor;
          const filename = item.file ? item.file.name : item.document.name;
          const name = vendor || filename;
          return <li key={item.id} className="queue-row">
            <span className={`queue-icon${item.status === 'ready' && !item.warning ? ' complete' : ''}`} aria-hidden="true">
              {item.status === 'ready' && !item.warning ? <Check size={18}/> : item.status === 'scanning' ? <LoaderCircle size={18} className="spin"/> : <FileText size={18}/>}
            </span>
            <div className="queue-details">
              <strong>{name}</strong>
              {vendor && <small>{filename}</small>}
              <small className={item.status === 'failed' ? 'danger' : undefined}>
                {item.status === 'ready' ? item.warning ? 'Needs manual details' : 'Ready to verify' :
                  item.status === 'failed' ? item.error : item.status === 'scanning' ? 'Scanning…' : 'Waiting to scan'}
              </small>
            </div>
            {item.status === 'ready' && <button className="button secondary queue-action" disabled={busy} aria-label={`Verify ${name}`} onClick={() => {
              setEditor(item.editor); setError(''); setNotice('');
              requestAnimationFrame(() => document.getElementById('scan-heading')?.focus());
            }}>Verify</button>}
            {item.status === 'failed' && <button className="button secondary queue-action" disabled={!online} aria-label={`Retry ${name}`} onClick={() => retryScan(item)}>Retry</button>}
            {item.status !== 'scanning' && <button className="icon-button" aria-label={`Remove ${name} from queue`} onClick={() => removeFromQueue(item.id)}><X size={17}/></button>}
          </li>;
        })}</ul>
      </section>}
      <div className="manual-entry-action"><button className="button secondary" disabled={busy} onClick={() => { setEditor(blank()); setError(''); setNotice(''); }}><Plus size={18}/>Add manually</button></div><div className="capture-foot"><ShieldCheck size={18}/><span>Originals stay private. Nothing is saved as an expense until you review it.</span></div>{!data.scanning && <div className="setup-note"><span className="tag">MANUAL MODE</span><p>Document upload and manual entry are ready. Add a Gemini API key to enable automatic extraction.</p></div>}<section className="draft-peek"><div><span className="eyebrow">WAITING IN YOUR DRAFT</span><h2>{drafts.length ? `${drafts.length} receipt${drafts.length === 1 ? '' : 's'}. One less thing to remember.` : 'A clean start.'}</h2><p>{drafts.length ? `${money(total)} ready to organise into a report.` : 'Your saved receipts will gather here, ready for a report.'}</p></div><button className="text-button" onClick={() => setTab('draft')}>Open draft<ArrowRight size={18}/></button></section></>}
      <input ref={camera} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" aria-label="Take receipt photo" onChange={e => { choose(e.target.files); e.target.value = ''; }}/><input ref={upload} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple aria-label="Upload receipt documents" onChange={e => { choose(e.target.files); e.target.value = ''; }}/></>}
      {tab === 'draft' && <><div className="page-heading"><div><span className="eyebrow">COLLECT NOW. COMPILE LATER.</span><h1>Your open draft<span className="accent">.</span></h1><p>Check the receipts, then give this collection a name.</p></div><button className="button secondary" onClick={() => setTab('scan')}><Plus size={18}/>Add receipt</button></div><div className="draft-summary"><div><span className="eyebrow">DRAFT TOTAL / INR</span><strong>{money(total)}</strong></div><p><b>{drafts.length}</b> receipt{drafts.length === 1 ? '' : 's'}<br/><span>Not yet in a report</span></p></div>{drafts.length ? <>{receiptList(drafts)}{closing ? <form className="close-form paper" onSubmit={event => { event.preventDefault(); void run(async () => { if (!reportRequest.current) reportRequest.current = crypto.randomUUID(); await action({ action: 'closeReport', id: reportRequest.current, name: reportName, ids: drafts.map(r => r.id) }); reportRequest.current = ''; setClosing(false); setReportName(''); setTab('reports'); setNotice('Report closed. Your totals and receipt details are now locked.'); }); }}><div><h2>A name for this collection.</h2><p>Closing locks all {drafts.length} receipts and their exchange rates.</p></div><label>Report name<input autoFocus required maxLength={120} value={reportName} onChange={e => setReportName(e.target.value)} placeholder="e.g. November client visit"/></label><div className="form-footer"><button className="button primary" disabled={busy || !online}><Archive size={18}/>Close report</button><button type="button" className="button secondary" onClick={() => setClosing(false)}>Keep as draft</button></div></form> : <div className="close-bar"><p>Everything accounted for?</p><button className="button primary" disabled={busy} onClick={() => { setClosing(true); reportRequest.current = ''; }}><Archive size={18}/>Close this report</button></div>}</> : <div className="empty paper"><ReceiptText size={48} strokeWidth={1.2}/><h2>Your next receipt belongs here.</h2><p>Take a photo, upload a bill, or add the details yourself.</p><button className="button primary" onClick={() => setTab('scan')}>Capture a receipt<ArrowRight size={18}/></button></div>}</>}
      {tab === 'reports' && <>{report ? <><button className="text-button back" onClick={() => setSelectedReport(null)}><ArrowLeft size={17}/>All reports</button><div className="page-heading"><div><span className="eyebrow">CLOSED & COLLECTED</span><h1>{report.name}</h1><p>Closed {new Date(report.closed_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-IN')} · Receipt details are locked.</p></div><a className="button secondary" href={`/api/reports/${report.id}`}><Download size={18}/>Export CSV</a></div><div className="draft-summary"><div><span className="eyebrow">REPORT TOTAL / INR</span><strong>{money(report.total_inr_minor)}</strong></div><p><b>{report.count}</b> receipts<br/><span>Verified and archived</span></p></div>{receiptList(reportRows, true)}<div className="category-summary paper"><h2>By category</h2>{categories.filter(c => reportRows.some(r => r.category === c)).map(c => <div key={c}><span>{c}</span><strong>{money(reportRows.filter(r => r.category === c).reduce((sum, r) => sum + r.inr_minor, 0))}</strong></div>)}</div><button className="text-button danger delete-report" disabled={busy} onClick={() => setConfirmDelete({ kind: 'Report', id: report.id, name: report.name })}><Trash2 size={16}/>Delete report and its receipts</button></> : <><div className="page-heading"><div><span className="eyebrow">THE PAPER TRAIL, TIDIED.</span><h1>Filed & finished<span className="accent">.</span></h1><p>Your closed expense reports, ready when you need them.</p></div><button className="button secondary" disabled={busy} onClick={() => void run(load)}><RefreshCw size={17}/>Refresh</button></div>{data.reports.length ? <div className="reports-grid">{data.reports.map(r => <article className="report-card paper" key={r.id}><div className="report-top"><Archive size={25} strokeWidth={1.4}/><span className="tag">CLOSED</span></div><h2>{r.name}</h2><p>{r.count} receipts · {new Date(r.closed_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-IN')}</p><strong>{money(r.total_inr_minor)}</strong><div className="report-footer"><button className="text-button" onClick={() => setSelectedReport(r.id)}>Open report<ArrowRight size={17}/></button><a className="icon-button" href={`/api/reports/${r.id}`} aria-label={`Export ${r.name}`}><Download size={18}/></a></div></article>)}</div> : <div className="empty paper"><Archive size={48} strokeWidth={1.2}/><h2>A home for finished reports.</h2><p>Close your first draft to see it here.</p><button className="button secondary" onClick={() => setTab('draft')}>Go to draft<ArrowRight size={18}/></button></div>}</>}</>}
      {tab === 'settings' && <><div className="page-heading"><div><span className="eyebrow">A FEW PRACTICAL THINGS</span><h1>Your workspace<span className="accent">.</span></h1><p>Private by default. Ready for the everyday.</p></div></div><div className="settings-grid"><section className="paper settings-card"><ShieldCheck size={26}/><h2>Account & storage</h2><dl><dt>Signed in as</dt><dd>{data.user.email}</dd><dt>Documents</dt><dd>{data.storage}</dd><dt>AI extraction</dt><dd>{data.scanning ? 'Gemini enabled' : 'Not configured — manual entry available'}</dd><dt>Password recovery</dt><dd>{data.recovery ? 'Email recovery enabled' : 'Not configured'}</dd></dl><button className="button secondary" disabled={busy} onClick={() => void signOut()}><LogOut size={17}/>Sign out</button></section><section className="paper settings-card"><Smartphone size={26}/><h2>Make it feel at home.</h2><p>{installed ? 'Billkeeper is running as an installed app.' : 'Install Billkeeper on your Android home screen. The same receipts are available on your desktop.'}</p>{install && <button className="button primary" onClick={() => void installApp()}><Plus size={18}/>Install Billkeeper</button>}{!installed && <p className="help-text">In Chrome on Android, open the browser menu and choose “Install app” or “Add to Home screen”. Installation needs HTTPS (or localhost).</p>}<p className="help-text">Scanning and saving need internet. Keep your review open if the connection drops.</p></section><section className="paper settings-card"><RefreshCw size={26}/><h2>Currency rates</h2><p>INR per 1 unit of foreign currency. Fetched daily and saved with each receipt.</p><dl className="currency-rates">{foreignCurrencies.map(currency => <div key={currency}><dt>{currency}</dt><dd>{data.currencyCache.rates.find(r => r.currency === currency) ? `₹${(data.currencyCache.rates.find(r => r.currency === currency)!.rate_micros / 1e6).toFixed(6)}` : 'Not fetched yet'}</dd></div>)}</dl><p className="help-text">Last successful fetch: <strong>{rateFetchedAt ? new Date(rateFetchedAt).toLocaleString('en-IN') : 'Never'}</strong><br/>Provider rates dated: {data.currencyCache.rates[0] ? new Date(data.currencyCache.rates[0].source_updated_at).toLocaleString('en-IN') : 'Unavailable'}</p>{data.currencyCache.stale && <p className="currency-warning" role="status">{rateFetchedAt ? 'Rates are overdue for refresh. Last good rates remain in use.' : 'No rates cached yet. Foreign receipts need a successful fetch before saving.'}</p>}{data.currencyCache.last_error && <p className="help-text">{data.currencyCache.last_error}</p>}<button className="button secondary" disabled={busy || !online} onClick={() => void run(async () => { await load(); })}><RefreshCw size={17}/>Check rates</button><p className="help-text currency-attribution"><a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates By Exchange Rate API</a></p></section></div></>}
    </main><footer className="page-footer">A PLACE FOR EVERY LITTLE BILL.<span><a href="https://www.exchangerate-api.com" target="_blank" rel="noreferrer">Rates By Exchange Rate API</a> · Billkeeper ✳</span></footer></div><nav className="mobile-nav" aria-label="Mobile navigation">{navigation}</nav>
    {confirmDelete && <dialog ref={deleteDialog} className="confirm-dialog paper" aria-labelledby="delete-heading" onCancel={() => setConfirmDelete(null)}><span className="eyebrow">PLEASE DOUBLE-CHECK</span><h2 id="delete-heading">Delete {confirmDelete.kind.toLowerCase()}?</h2><p><strong>{confirmDelete.name}</strong>{confirmDelete.kind === 'Report' ? ' and every receipt in it will be permanently removed.' : ' will be removed from your draft.'} This cannot be undone. Original files are retained privately.</p><div className="form-footer"><button className="button secondary" autoFocus disabled={busy} onClick={() => setConfirmDelete(null)}>Keep it</button><button className="button destructive" disabled={busy || !online} onClick={() => void run(async () => { await action({ action: `delete${confirmDelete.kind}`, id: confirmDelete.id }); if (confirmDelete.kind === 'Report') setSelectedReport(null); setConfirmDelete(null); setNotice('Deleted.'); })}><Trash2 size={17}/>Delete permanently</button></div></dialog>}
  </div>;
}
