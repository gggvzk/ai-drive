// =====================================================
// AI Drive — フロントエンド (MySQL + Cloudflare R2 + GitHub ログイン版)
// バックエンドAPI (/api/*) を介して全データを操作する。
// IndexedDBは使用しない。
// =====================================================

const API = '';  // 同一オリジンなので空でOK

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    credentials: 'include',
    headers: opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    ...opts,
  });
  if (res.status === 401) {
    showLoginScreen();
    throw new Error('認証が必要です');
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = j.message || j.error || msg; } catch (e) {}
    throw new Error(msg);
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return res.json();
  return res;
}

function loginWithGithub() {
  window.location.href = '/api/auth/github';
}
async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  window.location.reload();
}

function showLoginScreen() {
  document.getElementById('loginScreen').style.display = 'flex';
  document.querySelector('header').style.display = 'none';
  document.getElementById('navOverlay').style.display = 'none';
  document.getElementById('navDrawer').style.display = 'none';
  document.getElementById('tabBar').style.display = 'none';
  document.getElementById('toolbar').style.display = 'none';
  document.getElementById('breadcrumb').style.display = 'none';
  document.getElementById('storageInfo').style.display = 'none';
  document.getElementById('homeScreen').style.display = 'none';
  document.getElementById('contentArea').style.display = 'none';
}
function showAppScreen(user) {
  document.getElementById('loginScreen').style.display = 'none';
  document.querySelector('header').style.display = '';
  document.getElementById('userBadge').style.display = '';
  document.getElementById('ubAvatar').src = user.avatarUrl || '';
  document.getElementById('ubName').textContent = user.displayName || user.username || '';
}

// =====================================================
// Tab management
// =====================================================
const TAB_MYDRIVE = '__mydrive__';
const TAB_TRASH   = '__trash__';

let tabs        = [];   // [{id, name, icon, builtIn}]
let activeTabId = TAB_MYDRIVE;

function tabRoot(id) { return id; }

async function loadTabs() {
  const { tabs: t } = await api('/api/tabs');
  tabs = t;
}

async function saveUserTab(tab) {
  const { tab: created } = await api('/api/tabs', { method: 'POST', body: JSON.stringify({ name: tab.name }) });
  return created;
}

async function deleteUserTab(id) {
  await api('/api/tabs/' + encodeURIComponent(id), { method: 'DELETE' });
  tabs = tabs.filter(t => t.id !== id);
  if (activeTabId === id) activeTabId = TAB_MYDRIVE;
  renderTabs();
  openTab(activeTabId);
}

async function renameUserTab(id, newName) {
  await api('/api/tabs/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ name: newName }) });
  const t = tabs.find(t => t.id === id);
  if (t) t.name = newName;
  renderTabs(); renderNav(); renderHomeCards();
  if (id === activeTabId) renderBreadcrumb();
}

async function persistTabOrder() {
  const order = tabs.filter(t => !t.builtIn).map(t => t.id);
  await api('/api/tabs/reorder', { method: 'POST', body: JSON.stringify({ order }) }).catch(() => {});
}

// =====================================================
// UI: Tab bar + Nav drawer
// =====================================================
function renderTabs() {
  const bar = document.getElementById('tabBar');
  const draggableAttr = (t) => !t.builtIn ? 'draggable="true"' : '';
  bar.innerHTML = tabs.map(t => {
    return `<div class="tab${t.id===activeTabId?' active':''}" ${draggableAttr(t)} onclick="openTab('${escA(t.id)}')" data-tabid="${escA(t.id)}">
      ${t.icon} ${esc(t.name)}
    </div>`;
  }).join('') + `<div class="tab-add" title="新しいタブ (Ctrl+T)" onclick="showAddTabModal()">＋</div>`;
  bar.querySelectorAll('.tab[draggable="true"]').forEach(el => {
    el.addEventListener('dragstart', onTabDragStart);
    el.addEventListener('dragover',  onTabDragOver);
    el.addEventListener('drop',      onTabDrop);
    el.addEventListener('dragend',   onTabDragEnd);
    let tabLpt=null, tabDragEl=null;
    el.addEventListener('touchstart', e => {
      tabLpt = setTimeout(()=>{
        tabLpt=null;
        el.classList.add('tab-dragging');
        tabDragEl=el;
        if(navigator.vibrate)navigator.vibrate(40);
      }, 600);
    }, {passive:true});
    el.addEventListener('touchmove', e => {
      if(!tabDragEl)return;
      e.preventDefault();
      const touch=e.touches[0];
      const els=Array.from(bar.querySelectorAll('.tab[draggable="true"]'));
      for(const t2 of els){
        const r=t2.getBoundingClientRect();
        if(touch.clientX>=r.left&&touch.clientX<=r.right&&t2!==tabDragEl){
          const dragId=tabDragEl.dataset.tabid;
          const targetId=t2.dataset.tabid;
          swapUserTabs(dragId,targetId);
          break;
        }
      }
    }, {passive:false});
    el.addEventListener('touchend', () => {
      if(tabLpt){clearTimeout(tabLpt);tabLpt=null;}
      if(tabDragEl){tabDragEl.classList.remove('tab-dragging');tabDragEl=null;}
    });
    el.addEventListener('touchcancel', () => {
      if(tabLpt){clearTimeout(tabLpt);tabLpt=null;}
      if(tabDragEl){tabDragEl.classList.remove('tab-dragging');tabDragEl=null;}
    });
  });
}

// ===== タブドラッグ並び替え =====
let tabDragSrcId = null;
function onTabDragStart(e){
  tabDragSrcId = e.currentTarget.dataset.tabid;
  e.currentTarget.classList.add('tab-dragging');
  e.dataTransfer.effectAllowed='move';
}
function onTabDragOver(e){
  e.preventDefault(); e.dataTransfer.dropEffect='move';
}
function onTabDrop(e){
  e.preventDefault();
  const targetId = e.currentTarget.dataset.tabid;
  if(tabDragSrcId && tabDragSrcId !== targetId) swapUserTabs(tabDragSrcId, targetId);
}
function onTabDragEnd(e){
  e.currentTarget.classList.remove('tab-dragging');
  tabDragSrcId=null;
}
async function swapUserTabs(idA, idB){
  const iA=tabs.findIndex(t=>t.id===idA), iB=tabs.findIndex(t=>t.id===idB);
  if(iA<0||iB<0)return;
  if(tabs[iA].builtIn||tabs[iB].builtIn)return;
  [tabs[iA],tabs[iB]]=[tabs[iB],tabs[iA]];
  renderTabs(); renderNav(); renderHomeCards();
  await persistTabOrder();
}

function renderNav() {
  const el = document.getElementById('navItems');
  el.innerHTML =
    `<div class="nav-item${activeTabId===''?' active':''}" onclick="showHome();closeNav()">
       <span class="nav-icon">🏠</span>ホーム
     </div>` +
    tabs.map(t => {
      if(t.builtIn){
        return `<div class="nav-item${t.id===activeTabId?' active':''}" onclick="openTab('${escA(t.id)}');closeNav()">
          <span class="nav-icon">${t.icon}</span>${esc(t.name)}
        </div>`;
      }
      return `<div class="nav-item nav-user-item${t.id===activeTabId?' active':''}" draggable="true" data-tabid="${escA(t.id)}" style="justify-content:space-between;padding-right:6px">
        <span onclick="openTab('${escA(t.id)}');closeNav()" style="flex:1;display:flex;align-items:center;gap:10px;cursor:pointer">
          <span class="nav-icon">${t.icon}</span>${esc(t.name)}
        </span>
        <span style="display:flex;gap:2px">
          <span title="名前変更" onclick="showTabRenameFromNav('${escA(t.id)}')" style="padding:3px 5px;border-radius:5px;cursor:pointer;color:var(--muted);font-size:.85rem" onmouseover="this.style.background='var(--bg3)'" onmouseout="this.style.background=''">✏️</span>
          <span title="削除" onclick="confirmDeleteTabFromNav('${escA(t.id)}')" style="padding:3px 5px;border-radius:5px;cursor:pointer;color:var(--danger);font-size:.85rem" onmouseover="this.style.background='var(--bg3)'" onmouseout="this.style.background=''">🗑️</span>
        </span>
      </div>`;
    }).join('');

  let navDragSrcId = null;
  el.querySelectorAll('.nav-user-item').forEach(item => {
    item.addEventListener('dragstart', e => {
      navDragSrcId = item.dataset.tabid;
      item.classList.add('nav-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.stopPropagation();
    });
    item.addEventListener('dragover', e => {
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      item.classList.add('nav-drag-over');
    });
    item.addEventListener('dragleave', () => item.classList.remove('nav-drag-over'));
    item.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      item.classList.remove('nav-drag-over');
      const targetId = item.dataset.tabid;
      if(navDragSrcId && navDragSrcId !== targetId) swapUserTabs(navDragSrcId, targetId);
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('nav-dragging');
      navDragSrcId = null;
    });
    let navLpt = null, navDragEl = null;
    item.addEventListener('touchstart', e => {
      navLpt = setTimeout(() => {
        navLpt = null;
        navDragEl = item;
        navDragSrcId = item.dataset.tabid;
        item.classList.add('nav-dragging');
        if(navigator.vibrate) navigator.vibrate(40);
      }, 600);
    }, {passive:true});
    item.addEventListener('touchmove', e => {
      if(!navDragEl) { if(navLpt){clearTimeout(navLpt);navLpt=null;} return; }
      e.preventDefault();
      const touch = e.touches[0];
      el.querySelectorAll('.nav-user-item').forEach(ni => {
        const r = ni.getBoundingClientRect();
        if(touch.clientY>=r.top && touch.clientY<=r.bottom && ni !== navDragEl){
          swapUserTabs(navDragSrcId, ni.dataset.tabid);
          navDragSrcId = ni.dataset.tabid;
        }
      });
    }, {passive:false});
    item.addEventListener('touchend', () => {
      if(navLpt){clearTimeout(navLpt);navLpt=null;}
      if(navDragEl){navDragEl.classList.remove('nav-dragging');navDragEl=null;navDragSrcId=null;}
    });
    item.addEventListener('touchcancel', () => {
      if(navLpt){clearTimeout(navLpt);navLpt=null;}
      if(navDragEl){navDragEl.classList.remove('nav-dragging');navDragEl=null;navDragSrcId=null;}
    });
  });
}

function showTabRenameFromNav(id){
  closeNav();
  const t=tabs.find(t=>t.id===id); if(!t)return;
  modalAction='renameTab'; currentCtxTabId=id;
  document.getElementById('modalTitle').textContent='✏️ タブ名を変更';
  document.getElementById('modalInput').value=t.name;
  document.getElementById('extHint').textContent='';
  document.getElementById('modalOverlay').classList.add('show');
  setTimeout(()=>{const i=document.getElementById('modalInput');i.focus();i.select();},80);
}
function confirmDeleteTabFromNav(id){
  closeNav();
  const t=tabs.find(t=>t.id===id); if(!t)return;
  showConfirm('タブを削除',`「${t.name}」タブとその中のファイルをすべて削除しますか？`,async()=>{
    await deleteUserTab(id);
    showToast(`「${t.name}」を削除しました`,'info');
  });
}

function toggleNav() {
  document.getElementById('navDrawer').classList.toggle('open');
  document.getElementById('navOverlay').classList.toggle('show');
}
function closeNav() {
  document.getElementById('navDrawer').classList.remove('open');
  document.getElementById('navOverlay').classList.remove('show');
}

// =====================================================
// Tab operations
// =====================================================
function showHome() {
  activeTabId = '';
  currentPath = '';
  isSearchMode = false;
  document.getElementById('searchInput').value = '';
  document.getElementById('srHdr').style.display = 'none';
  document.getElementById('homeScreen').classList.add('show');
  document.getElementById('contentArea').classList.remove('show');
  document.getElementById('toolbar').style.display = 'none';
  document.getElementById('breadcrumb').innerHTML = '';
  document.getElementById('storageInfo').textContent = '';
  renderTabs(); renderNav();
  renderHomeCards();
  saveSession();
}

function renderHomeCards() {
  const el = document.getElementById('homeCards');
  const builtIn = tabs.filter(t => t.builtIn);
  const userTabs = tabs.filter(t => !t.builtIn);
  el.innerHTML =
    builtIn.map(t => `
      <div class="home-card${t.id===TAB_TRASH?' trash-card':''}" onclick="openTab('${escA(t.id)}')">
        <div class="hc-icon">${t.icon}</div>
        <div class="hc-name">${esc(t.name)}</div>
        <div class="hc-desc">${t.id===TAB_TRASH?'削除されたファイル':'ファイルとフォルダ'}</div>
      </div>`).join('') +
    userTabs.map(t => `
      <div class="home-card user-tab-card" draggable="true" style="position:relative" data-tabid="${escA(t.id)}" onclick="openTab('${escA(t.id)}')">
        <div class="hc-icon">${t.icon}</div>
        <div class="hc-name">${esc(t.name)}</div>
        <div class="hc-desc">カスタムタブ</div>
        <span class="hc-more" onclick="event.stopPropagation();tabMoreMenu(event,'${escA(t.id)}')">⋮</span>
      </div>`).join('') +
    `<div class="home-card add-card" onclick="showAddTabModal()" title="新しいタブ (Ctrl+T)">＋<div style="font-size:.75rem;margin-top:4px">新しいタブ</div></div>`;

  let hcDragSrcId = null;
  el.querySelectorAll('.user-tab-card').forEach(card => {
    card.addEventListener('dragstart', e => {
      hcDragSrcId = card.dataset.tabid;
      card.classList.add('card-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.stopPropagation();
    });
    card.addEventListener('dragover', e => {
      e.preventDefault(); e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      card.classList.add('card-drag-over');
    });
    card.addEventListener('dragleave', e => { card.classList.remove('card-drag-over'); });
    card.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation();
      card.classList.remove('card-drag-over');
      const targetId = card.dataset.tabid;
      if(hcDragSrcId && hcDragSrcId !== targetId) swapUserTabs(hcDragSrcId, targetId);
    });
    card.addEventListener('dragend', e => {
      card.classList.remove('card-dragging');
      hcDragSrcId = null;
    });
    let hcLpt = null, hcDragCard = null;
    card.addEventListener('touchstart', e => {
      hcLpt = setTimeout(() => {
        hcLpt = null;
        hcDragCard = card;
        hcDragSrcId = card.dataset.tabid;
        card.classList.add('card-dragging');
        if(navigator.vibrate) navigator.vibrate(40);
      }, 600);
    }, {passive:true});
    card.addEventListener('touchmove', e => {
      if(!hcDragCard) { if(hcLpt){clearTimeout(hcLpt);hcLpt=null;} return; }
      e.preventDefault();
      const touch = e.touches[0];
      el.querySelectorAll('.user-tab-card').forEach(c => {
        const r = c.getBoundingClientRect();
        if(touch.clientX>=r.left && touch.clientX<=r.right && touch.clientY>=r.top && touch.clientY<=r.bottom && c !== hcDragCard){
          swapUserTabs(hcDragSrcId, c.dataset.tabid);
          hcDragSrcId = c.dataset.tabid;
        }
      });
    }, {passive:false});
    card.addEventListener('touchend', () => {
      if(hcLpt){clearTimeout(hcLpt);hcLpt=null;}
      if(hcDragCard){hcDragCard.classList.remove('card-dragging');hcDragCard=null;hcDragSrcId=null;}
    });
    card.addEventListener('touchcancel', () => {
      if(hcLpt){clearTimeout(hcLpt);hcLpt=null;}
      if(hcDragCard){hcDragCard.classList.remove('card-dragging');hcDragCard=null;hcDragSrcId=null;}
    });
  });
}

function openTab(id) {
  activeTabId = id;
  currentPath = tabRoot(id);
  isSearchMode = false;
  document.getElementById('searchInput').value = '';
  document.getElementById('srHdr').style.display = 'none';
  focusedIndex = -1;
  exitSelect();
  document.getElementById('homeScreen').classList.remove('show');
  document.getElementById('contentArea').classList.add('show');
  document.getElementById('toolbar').style.display = '';
  renderTabs(); renderNav();
  saveSession();
  loadFiles();
}

let addTabMode = false;
function showAddTabModal() {
  addTabMode = true;
  modalAction = 'addTab';
  document.getElementById('modalTitle').textContent = '📂 新しいタブ名';
  document.getElementById('modalInput').value = '';
  document.getElementById('extHint').textContent = '';
  document.getElementById('modalOverlay').classList.add('show');
  setTimeout(()=>document.getElementById('modalInput').focus(), 80);
}

function tabMoreMenu(e, tabId) {
  e.stopPropagation();
  currentCtxTabId = tabId;
  const menu = document.getElementById('ctxMenu');
  menu.innerHTML =
    `<div class="ctx-item" onclick="showTabRename('${escA(tabId)}')"><span class="mi">✏️</span>名前を変更</div>` +
    `<hr class="ctx-sep">` +
    `<div class="ctx-item danger" onclick="confirmDeleteTab('${escA(tabId)}')"><span class="mi">🗑️</span>タブを削除</div>`;
  menu.classList.add('show');
  const x = e.clientX || (e.target.getBoundingClientRect().left);
  const y = e.clientY || (e.target.getBoundingClientRect().bottom);
  setTimeout(()=>{
    const mw=menu.offsetWidth||180, mh=menu.offsetHeight||100;
    menu.style.left=Math.min(x,window.innerWidth-mw-8)+'px';
    menu.style.top=Math.min(y,window.innerHeight-mh-8)+'px';
  },0);
  setTimeout(()=>document.addEventListener('click',closeCtxOuter,{once:true}),0);
}

let currentCtxTabId = null;
function showTabRename(id) {
  closeCtx();
  const t = tabs.find(t=>t.id===id);
  if (!t) return;
  modalAction = 'renameTab';
  currentCtxTabId = id;
  document.getElementById('modalTitle').textContent = '✏️ タブ名を変更';
  document.getElementById('modalInput').value = t.name;
  document.getElementById('extHint').textContent = '';
  document.getElementById('modalOverlay').classList.add('show');
  setTimeout(()=>{ const i=document.getElementById('modalInput'); i.focus(); i.select(); },80);
}

function confirmDeleteTab(id) {
  closeCtx();
  const t = tabs.find(t=>t.id===id);
  if (!t) return;
  showConfirm('タブを削除',`「${t.name}」タブとその中のファイルをすべて削除しますか？`, async()=>{
    await deleteUserTab(id);
    showToast(`「${t.name}」を削除しました`,'info');
  });
}

// =====================================================
// Clipboard (サーバー側 clipboard_items テーブルで管理)
// =====================================================
let clipboard  = [];   // [{id, op, name, type, sourcePath, size}]
let clipSel    = new Set();

async function refreshClipboard() {
  const { clipboard: c } = await api('/api/clipboard');
  clipboard = c;
}

async function clipAdd(item, op) {
  const { id } = await api('/api/clipboard/add', { method: 'POST', body: JSON.stringify({ path: item.fullPath, op }) });
  await refreshClipboard();
  return id;
}

function updatePasteBtn() {
  const btn = document.getElementById('pasteBtn');
  const bdg = document.getElementById('pasteBadge');
  if (clipboard.length && activeTabId && activeTabId !== TAB_TRASH) {
    btn.style.display=''; bdg.textContent='('+clipboard.length+')';
  } else { btn.style.display='none'; bdg.textContent=''; }
}

async function clearClipboard() {
  await api('/api/clipboard/clear', { method: 'POST' });
  clipboard=[]; clipSel.clear(); updatePasteBtn();
  renderFiles(filteredFiles); closePasteModal();
  showToast('クリップボードを空にしました','info');
}

function clipSelAll() {
  if (clipSel.size===clipboard.length) clipSel.clear();
  else clipboard.forEach(c=>clipSel.add(c.id));
  renderClipList();
}

// =====================================================
// State
// =====================================================
let currentPath   = TAB_MYDRIVE;
let allFiles      = [];
let filteredFiles = [];
let selItems      = new Set();
let isSelect      = false;
let lpt           = null;
let ctxItem       = null;
let modalAction   = null;
let confirmCb     = null;
let focusedIndex  = -1;
let isSearchMode  = false;

// =====================================================
// Undo/Redo（サーバー側スコープ・スナップショット方式）
// =====================================================
async function doUndo() {
  const r = await api('/api/undo', { method: 'POST' });
  if (r.ok) { showToast('元に戻しました: ' + (r.description||''),'info'); loadFiles(); }
  else showToast('元に戻す操作がありません','info');
}
async function doRedo() {
  const r = await api('/api/redo', { method: 'POST' });
  if (r.ok) { showToast('やり直しました: ' + (r.description||''),'info'); loadFiles(); }
  else showToast('やり直す操作がありません','info');
}

// =====================================================
// Utility
// =====================================================
function joinPath(a,b) { return a?a+'/'+b:b; }
function isTrash(p) { return p===TAB_TRASH||p.startsWith(TAB_TRASH+'/'); }
function esc(s)  { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escA(s) { return String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;'); }
function fmtSz(b) {
  if(!b)return'';
  if(b<1024)return b+' B';
  if(b<1048576)return(b/1024).toFixed(1)+' KB';
  if(b<1073741824)return(b/1048576).toFixed(1)+' MB';
  return(b/1073741824).toFixed(2)+' GB';
}
function mime(n) {
  const e=n.split('.').pop().toLowerCase();
  const m={html:'text/html',css:'text/css',js:'application/javascript',json:'application/json',txt:'text/plain',pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml',mp4:'video/mp4',mp3:'audio/mpeg',wav:'audio/wav',zip:'application/zip',py:'text/x-python',md:'text/markdown',csv:'text/csv'};
  return m[e]||'application/octet-stream';
}
function emoji(item) {
  if(item.fullPath===TAB_TRASH||item.isTrash)return'🗑️';
  if(item.type==='folder')return'📁';
  const e=item.name.split('.').pop().toLowerCase();
  if(['png','jpg','jpeg','gif','webp','svg','bmp'].includes(e))return'🖼️';
  if(['mp4','webm','mkv','mov','avi'].includes(e))return'🎬';
  if(['mp3','ogg','wav','flac'].includes(e))return'🎵';
  if(e==='pdf')return'📄';
  if(['zip','gz','tar','7z','rar'].includes(e))return'🗜️';
  if(['js','ts','py','c','cpp','java','html','css','json','xml','sh'].includes(e))return'💻';
  if(['txt','md','csv','log'].includes(e))return'📝';
  if(['doc','docx'].includes(e))return'📘';
  if(['xls','xlsx'].includes(e))return'📗';
  if(['ppt','pptx'].includes(e))return'📙';
  return'📄';
}
function showToast(msg,type='info') {
  const icon=type==='success'?'✅':type==='error'?'❌':'ℹ️';
  const t=document.createElement('div');
  t.className='toast '+type;
  t.innerHTML='<span>'+icon+'</span><span>'+esc(msg)+'</span>';
  document.getElementById('toastWrap').appendChild(t);
  setTimeout(()=>t.remove(),3000);
}

// =====================================================
// API helpers (ファイル/フォルダ一覧など)
// =====================================================
async function listChildren(parentPath) {
  const { items } = await api('/api/items?path=' + encodeURIComponent(parentPath));
  return items;
}

async function resolveDestPath(parent, name, type) {
  // サーバー側で重複回避を行うため、クライアントでは使用しない場面が多いが
  // ペーストプレビュー等のために簡易版を残す（実際の確定はサーバー側で行う）
  return joinPath(parent, name);
}

// =====================================================
// Navigation
// =====================================================
let navHistory    = {};
let navHistoryIdx = {};

function navPush(path) {
  const id = activeTabId;
  if (!navHistory[id]) { navHistory[id]=[]; navHistoryIdx[id]=-1; }
  const h=navHistory[id]; const idx=navHistoryIdx[id];
  if(h[idx]===path)return;
  navHistory[id]=h.slice(0,idx+1); navHistory[id].push(path);
  navHistoryIdx[id]=navHistory[id].length-1;
}

function navTo(path) {
  isSearchMode=false;
  document.getElementById('searchInput').value='';
  document.getElementById('srHdr').style.display='none';
  currentPath=path; focusedIndex=-1;
  exitSelect(); navPush(path); saveSession(); loadFiles();
}

function navBack() {
  const id=activeTabId; const h=navHistory[id]; let idx=navHistoryIdx[id]||0;
  if(idx>0){ navHistoryIdx[id]=idx-1; currentPath=h[idx-1]; focusedIndex=-1; exitSelect(); saveSession(); loadFiles(); }
}

function navForward() {
  const id=activeTabId; const h=navHistory[id]||[]; let idx=navHistoryIdx[id]||0;
  if(idx<h.length-1){ navHistoryIdx[id]=idx+1; currentPath=h[idx+1]; focusedIndex=-1; exitSelect(); saveSession(); loadFiles(); }
}

function renderBreadcrumb() {
  const el    = document.getElementById('breadcrumb');
  const crBtn = document.getElementById('clearRootBtn');
  const emBtn = document.getElementById('emptyTrashBtn');
  const nfBtn = document.getElementById('newFolderBtn');
  const upBtn = document.getElementById('uploadBtn');

  const tabRoot_ = tabRoot(activeTabId);
  const inTrash  = activeTabId === TAB_TRASH;

  let html = `<span class="bc-item" onclick="navTo('${escA(tabRoot_)}')">${tabs.find(t=>t.id===activeTabId)?.icon||'📂'} ${esc(tabs.find(t=>t.id===activeTabId)?.name||activeTabId)}</span>`;
  if (currentPath !== tabRoot_) {
    const rel = currentPath.slice(tabRoot_.length+1);
    rel.split('/').forEach((part,i,arr)=>{
      const p = tabRoot_+'/'+arr.slice(0,i+1).join('/');
      html += '<span class="bc-sep">›</span>';
      html += i===arr.length-1
        ? '<span class="bc-cur">'+esc(part)+'</span>'
        : `<span class="bc-item" onclick="navTo('${escA(p)}')">` +esc(part)+'</span>';
    });
  }
  el.innerHTML = html;

  if (inTrash) {
    nfBtn.style.display='none'; upBtn.style.display='none';
    crBtn.style.display='none';
    emBtn.style.display = currentPath===TAB_TRASH?'':'none';
  } else {
    nfBtn.style.display=''; upBtn.style.display='';
    crBtn.style.display = currentPath===tabRoot_?'':'none';
    emBtn.style.display='none';
  }
  updatePasteBtn();
}

async function loadFiles() {
  document.getElementById('loadingEl').style.display='';
  document.getElementById('fileList').style.display='none';
  document.getElementById('emptyState').style.display='none';
  renderBreadcrumb();
  try {
    allFiles=await listChildren(currentPath);
    filteredFiles=allFiles;
    renderFiles(filteredFiles);
    updateStorage();
  } catch(e){showToast('読み込みエラー: '+e.message,'error');}
  document.getElementById('loadingEl').style.display='none';
}

// =====================================================
// Search  (全タブ対象、ゴミ箱は除外、ファイル+フォルダ両方)
// =====================================================
let searchDebounce = null;
function onSearch() {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(doSearch, 250);
}
async function doSearch() {
  const q=document.getElementById('searchInput').value.trim();
  const hdr=document.getElementById('srHdr');
  if(!q){
    isSearchMode=false; hdr.style.display='none';
    filteredFiles=allFiles; renderFiles(filteredFiles); return;
  }
  isSearchMode=true;
  try {
    const { items } = await api('/api/items/search?q=' + encodeURIComponent(q));
    hdr.style.display=''; hdr.textContent=`🔍「${q}」の検索結果: ${items.length}件（全タブ対象）`;
    filteredFiles=items; renderFiles(filteredFiles,true);
  } catch(e){ showToast('検索エラー: '+e.message,'error'); }
}

function updateStorage() {
  let sz=0, fc=0, dc=0;
  for(const m of filteredFiles){
    if(m.type==='file'){sz+=m.size||0;fc++;}
    else if(m.type==='folder') dc++;
  }
  let txt='';
  if(!filteredFiles.length){txt='（空）';}
  else{
    const parts=[];
    if(fc)parts.push(fc+'個のファイル');
    if(dc)parts.push(dc+'個のフォルダ');
    if(!parts.length)parts.push('0件');
    txt=parts.join('・')+(sz&&!isTrash(currentPath)?'・'+fmtSz(sz):'');
  }
  document.getElementById('storageInfo').textContent=isSearchMode?'':'合計: '+txt;
}

// =====================================================
// Render files
// =====================================================
function renderFiles(files, searchMode=false) {
  const list=document.getElementById('fileList');
  const empty=document.getElementById('emptyState');
  if(!files.length){list.style.display='none';empty.style.display='';return;}
  list.style.display='';empty.style.display='none';
  list.className='file-list'+(isSelect?' select-mode':'');
  list.innerHTML=files.map((item,idx)=>{
    const isSel=selItems.has(item.fullPath);
    const isFoc=idx===focusedIndex;
    let meta=item.type==='folder'
      ?(item.folderCount>0?item.folderCount+'個のファイル'+(item.folderSize>0?'・'+fmtSz(item.folderSize):''):'空のフォルダ')
      :(fmtSz(item.size)||'')+(item.modifiedAt?'・'+new Date(item.modifiedAt).toLocaleDateString('ja-JP'):'');
    if(searchMode&&item.path)meta=(meta?meta+' · ':'')+'📂 '+item.path;
    const showMore=true;
    return `<div class="file-item${isSel?' selected':''}${isFoc?' focused':''}" tabindex="0" data-path="${escA(item.fullPath)}" data-type="${item.type}" data-idx="${idx}">
      <div class="chk"></div>
      <div class="fi-icon">${emoji(item)}</div>
      <div class="fi-info">
        <div class="fi-name">${esc(item.name)}</div>
        <div class="fi-meta">${esc(meta)}</div>
      </div>
      ${showMore?`<button class="more-btn" onclick="handleMore(event,'${escA(item.fullPath)}','${item.type}')">⋮</button>`:''}
    </div>`;
  }).join('');

  list.querySelectorAll('.file-item').forEach(el=>{
    const path=el.dataset.path, type=el.dataset.type, idx=parseInt(el.dataset.idx);
    el.addEventListener('click',e=>{
      if(e.target.closest('.more-btn'))return;
      if(e.shiftKey){if(!isSelect)enterSelect();rangeSelect(idx);return;}
      if(e.ctrlKey||e.metaKey){enterSelect();toggleSel(path);return;}
      if(isSelect){toggleSel(path);return;}
      if(type==='folder'){
        if(isSearchMode){
          const tab=tabs.find(t=>path===t.id||path.startsWith(t.id+'/'));
          if(tab&&tab.id!==activeTabId){
            activeTabId=tab.id;
            document.getElementById('homeScreen').classList.remove('show');
            document.getElementById('contentArea').classList.add('show');
            document.getElementById('toolbar').style.display='';
            renderTabs();renderNav();
          }
        }
        navTo(path);
      }
    });
    el.addEventListener('contextmenu',e=>{ e.preventDefault(); });
    el.addEventListener('touchstart',e=>{
      if(e.target.closest('.more-btn'))return;
      lpt=setTimeout(()=>{lpt=null;if(navigator.vibrate)navigator.vibrate(40);enterSelect();toggleSel(path);},750);
    },{passive:true});
    el.addEventListener('touchend',()=>{if(lpt){clearTimeout(lpt);lpt=null;}});
    el.addEventListener('touchmove',()=>{if(lpt){clearTimeout(lpt);lpt=null;}});
    el.addEventListener('focus',()=>{focusedIndex=idx;updateFocusVis();});
  });
}

function updateFocusVis() {
  document.querySelectorAll('.file-item').forEach((el,i)=>el.classList.toggle('focused',i===focusedIndex));
}

// =====================================================
// Select
// =====================================================
function enterSelect() {
  isSelect=true;
  const inTr=isTrash(currentPath);
  document.getElementById('batchActions').classList.add('show');
  document.getElementById('batchCopyBtn').style.display=inTr?'none':'';
  document.getElementById('batchCutBtn').style.display=inTr?'none':'';
  document.getElementById('batchRestoreBtn').style.display=inTr?'':'none';
  document.getElementById('batchDelBtn').textContent=inTr?'🗑️ 完全削除':'🗑️ 削除';
  renderFiles(filteredFiles);
}
function exitSelect() {
  isSelect=false; selItems.clear();
  document.getElementById('batchActions').classList.remove('show');
  updateSelCount(); if(filteredFiles.length)renderFiles(filteredFiles);
}
function toggleSel(path){selItems.has(path)?selItems.delete(path):selItems.add(path);updateSelCount();renderFiles(filteredFiles);}
function updateSelCount(){document.getElementById('selCount').textContent=selItems.size+'個選択中';}
function selectAll(){filteredFiles.forEach(f=>selItems.add(f.fullPath));updateSelCount();renderFiles(filteredFiles);}

let lastSelIdx=-1;
function rangeSelect(to){
  const from=lastSelIdx>=0?lastSelIdx:to;
  const [lo,hi]=[Math.min(from,to),Math.max(from,to)];
  for(let i=lo;i<=hi;i++)if(filteredFiles[i])selItems.add(filteredFiles[i].fullPath);
  lastSelIdx=to; updateSelCount(); renderFiles(filteredFiles);
}

// =====================================================
// Context menu
// =====================================================
function handleMore(e,path,type){
  e.stopPropagation();e.preventDefault();
  ctxItem=allFiles.find(f=>f.fullPath===path)||filteredFiles.find(f=>f.fullPath===path)||{fullPath:path,type,name:path.split('/').pop()};
  showCtxMenu(e);
}

function showCtxMenu(e) {
  const menu=document.getElementById('ctxMenu');
  const item=ctxItem;
  const isZip=item.name&&item.name.toLowerCase().endsWith('.zip');
  const isDir=item.type==='folder';
  const inTr=isTrash(item.fullPath);
  let html='';
  if(inTr){
    html+=`<div class="ctx-item success" onclick="restoreItem()"><span class="mi">♻️</span>復元（元の場所へ）</div>`;
    html+=`<hr class="ctx-sep">`;
    html+=`<div class="ctx-item danger" onclick="permDelete()"><span class="mi">🗑️</span>完全削除</div>`;
  } else {
    if(!isDir) html+=`<div class="ctx-item" onclick="dlFile()"><span class="mi">⬇️</span>ダウンロード</div>`;
    else html+=`<div class="ctx-item" onclick="dlFolderZip()"><span class="mi">🗜️</span>ZIPでダウンロード</div>`;
    html+=`<div class="ctx-item" onclick="showRenameModal()"><span class="mi">✏️</span>名前を変更</div>`;
    html+=`<hr class="ctx-sep">`;
    html+=`<div class="ctx-item" onclick="ctxCopy()"><span class="mi">📋</span>コピー</div>`;
    html+=`<div class="ctx-item" onclick="ctxCut()"><span class="mi">✂️</span>切り取り</div>`;
    if(!isDir){html+=`<hr class="ctx-sep">`;html+=`<div class="ctx-item" onclick="zipItem()"><span class="mi">🗜️</span>ZIP圧縮</div>`;}
    if(isZip) html+=`<div class="ctx-item" onclick="unzipItem()"><span class="mi">📂</span>ZIP解凍</div>`;
    if(isDir){html+=`<hr class="ctx-sep">`;html+=`<div class="ctx-item" onclick="clearFolder()"><span class="mi">🧹</span>フォルダ内を空にする</div>`;}
    html+=`<hr class="ctx-sep">`;
    html+=`<div class="ctx-item danger" onclick="moveToTrash()"><span class="mi">🗑️</span>削除（ゴミ箱へ）</div>`;
  }
  menu.innerHTML=html; menu.classList.add('show');
  let x=e.clientX||200, y=e.clientY||200;
  setTimeout(()=>{
    const mw=menu.offsetWidth||210,mh=menu.offsetHeight||280;
    menu.style.left=Math.min(x,window.innerWidth-mw-8)+'px';
    menu.style.top=Math.min(y,window.innerHeight-mh-8)+'px';
  },0);
  setTimeout(()=>document.addEventListener('click',closeCtxOuter,{once:true}),0);
}
function closeCtxOuter(e){if(!document.getElementById('ctxMenu').contains(e.target))closeCtx();}
function closeCtx(){document.getElementById('ctxMenu').classList.remove('show');}

async function ctxCopy(){
  closeCtx();const item=ctxItem;
  try { await clipAdd(item,'copy'); updatePasteBtn(); showToast('"'+item.name+'" をコピーしました','success'); }
  catch(e){ showToast('コピー失敗: '+e.message,'error'); }
}
async function ctxCut(){
  closeCtx();const item=ctxItem;
  try { await clipAdd(item,'cut'); updatePasteBtn(); showToast('"'+item.name+'" を切り取りました（ペースト時に移動確定）','info'); }
  catch(e){ showToast('切り取り失敗: '+e.message,'error'); }
}

// =====================================================
// Paste modal
// =====================================================
async function showPasteModal(){
  await refreshClipboard();
  clipSel=new Set(clipboard.map(c=>c.id));
  document.getElementById('pasteDest').textContent=currentPath||'ルート';
  renderClipList();
  document.getElementById('pasteOverlay').classList.add('show');
}
function closePasteModal(){document.getElementById('pasteOverlay').classList.remove('show');}

function renderClipList(){
  const el=document.getElementById('clipList');
  if(!clipboard.length){el.innerHTML='';return;}
  el.innerHTML=clipboard.map(c=>{
    const sel=clipSel.has(c.id);
    const opLbl=c.op==='cut'?'✂️ 切り取り':'📋 コピー';
    return `<div class="clip-item${sel?' sel':''}" onclick="toggleClipSel('${escA(c.id)}')">
      <div class="ci-icon">${emoji(c)}</div>
      <div class="ci-info"><div class="ci-name">${esc(c.name)}</div>
      <div class="ci-type${c.op==='cut'?' cut':''}">${esc(opLbl)}</div></div>
      <button class="ci-rm" onclick="removeClip(event,'${escA(c.id)}')">✕</button>
    </div>`;
  }).join('');
}
function toggleClipSel(id){clipSel.has(id)?clipSel.delete(id):clipSel.add(id);renderClipList();}
async function removeClip(e,id){
  e.stopPropagation();
  await api('/api/clipboard/' + encodeURIComponent(id), { method: 'DELETE' }).catch(()=>{});
  clipboard=clipboard.filter(c=>c.id!==id);clipSel.delete(id);
  renderClipList();updatePasteBtn();if(!clipboard.length)closePasteModal();
}

async function executePaste(){
  if(!clipSel.size){showToast('ペーストするアイテムを選択してください','error');return;}
  const ids=[...clipSel];
  closePasteModal();
  showUpProg(0,'ペースト中...','📋 ペースト中...');
  try {
    const r = await api('/api/clipboard/paste', { method: 'POST', body: JSON.stringify({ ids, destPath: currentPath }) });
    hideUpProg();
    await refreshClipboard();
    clipSel.clear();
    updatePasteBtn();
    loadFiles();
    if (r.count) showToast(r.count+'個ペーストしました','success');
    if (r.errors && r.errors.length) r.errors.forEach(msg => showToast(msg, 'error'));
  } catch(e) {
    hideUpProg();
    showToast('ペースト失敗: '+e.message,'error');
  }
}

// =====================================================
// Trash
// =====================================================
async function moveToTrash(item){
  closeCtx();
  if(!item)item=ctxItem;if(!item)return;
  try {
    await api('/api/items/trash', { method: 'POST', body: JSON.stringify({ path: item.fullPath }) });
    showToast('"'+item.name+'" をゴミ箱に移動しました','info');loadFiles();
  } catch(e){ showToast('削除失敗: '+e.message,'error'); }
}

async function restoreItem(item){
  closeCtx();
  if(!item)item=ctxItem;if(!item)return;
  try {
    await api('/api/items/restore', { method: 'POST', body: JSON.stringify({ path: item.fullPath }) });
    showToast('"'+item.name+'" を復元しました','success');loadFiles();
  } catch(e){ showToast('復元失敗: '+e.message,'error'); }
}

function permDelete(item){
  closeCtx();
  if(!item)item=ctxItem;if(!item)return;
  showConfirm('完全削除の確認','完全に削除しますか？\n(完全に削除したら復元できません。)',async()=>{
    try {
      await api('/api/items/delete-permanent', { method: 'POST', body: JSON.stringify({ path: item.fullPath }) });
      showToast('"'+item.name+'" を完全削除しました','success');loadFiles();
    } catch(e){ showToast('削除失敗: '+e.message,'error'); }
  },'削除');
}

function emptyTrash(){
  showConfirm('ゴミ箱を空にする','ゴミ箱内のすべてのファイル・フォルダを完全に削除しますか？\n(この操作は取り消せません。)',async()=>{
    try {
      await api('/api/items/empty-trash', { method: 'POST' });
      showToast('ゴミ箱を空にしました','success');loadFiles();
    } catch(e){ showToast('エラー: '+e.message,'error'); }
  },'削除');
}

function deleteBatch(){
  const inTr=isTrash(currentPath);
  const items=filteredFiles.filter(f=>selItems.has(f.fullPath));
  if(inTr){
    showConfirm('一括完全削除',items.length+'個を完全に削除しますか？（復元できません）',async()=>{
      showUpProg(0,'削除中...','🗑️ 一括削除中...');
      try {
        await api('/api/items/delete-permanent-bulk', { method: 'POST', body: JSON.stringify({ paths: items.map(i=>i.fullPath) }) });
        hideUpProg();
        showToast(items.length+'個を完全削除しました','success');exitSelect();loadFiles();
      } catch(e){ hideUpProg(); showToast('削除失敗: '+e.message,'error'); }
    },'削除');
  } else {
    showConfirm('一括削除',items.length+'個をゴミ箱に移動しますか？',async()=>{
      showUpProg(0,'0 / '+items.length,'🗑️ ゴミ箱に移動中...');
      try {
        await api('/api/items/trash-bulk', { method: 'POST', body: JSON.stringify({ paths: items.map(i=>i.fullPath) }) });
        hideUpProg();showToast(items.length+'個をゴミ箱に移動しました','info');exitSelect();loadFiles();
      } catch(e){ hideUpProg(); showToast('削除失敗: '+e.message,'error'); }
    },'削除');
  }
}

async function batchRestore(){
  if(!selItems.size)return;
  const items=filteredFiles.filter(f=>selItems.has(f.fullPath));
  try {
    const r = await api('/api/items/restore-bulk', { method: 'POST', body: JSON.stringify({ paths: items.map(i=>i.fullPath) }) });
    if(r.count)showToast(r.count+'個を復元しました','success');
  } catch(e){ showToast('復元失敗: '+e.message,'error'); }
  exitSelect();loadFiles();
}

async function clearRootFolder(){
  showConfirm('タブを空にする',`現在のタブ「${tabs.find(t=>t.id===activeTabId)?.name}」のすべてのファイル・フォルダを削除しますか？`,async()=>{
    try {
      await api('/api/items/clear', { method: 'POST', body: JSON.stringify({ rootPath: tabRoot(activeTabId) }) });
      showToast('タブを空にしました','success');loadFiles();
    } catch(e){ showToast('エラー: '+e.message,'error'); }
  });
}

// =====================================================
// Upload
// =====================================================
function triggerUpload(){
  if(isTrash(currentPath)){showToast('ゴミ箱へのアップロードはできません','error');return;}
  document.getElementById('fileInput').click();
}
async function handleFileUpload(fileList){
  if(!fileList||!fileList.length)return;
  const files=Array.from(fileList);
  showUpProg(0,'アップロード中...','⬆️ アップロード中...');
  const fd = new FormData();
  fd.append('parentPath', currentPath);
  for(const f of files) fd.append('files', f, f.name);
  try {
    const res = await fetch('/api/items/upload', { method: 'POST', credentials: 'include', body: fd });
    if (res.status === 401) { showLoginScreen(); throw new Error('認証が必要です'); }
    const data = await res.json();
    const okCount = (data.results||[]).filter(r=>r.ok).length;
    const failed = (data.results||[]).filter(r=>!r.ok);
    document.getElementById('fileInput').value='';
    hideUpProg();
    showToast(okCount+'個アップロードしました','success');
    failed.forEach(f => showToast(f.name+' アップロード失敗: '+f.error,'error'));
    loadFiles();
  } catch(e){
    hideUpProg();
    showToast('アップロード失敗: '+e.message,'error');
  }
}
function showUpProg(p,l,title='⬆️ アップロード中...'){
  const el=document.getElementById('uprog');
  el.classList.add('show');
  document.getElementById('pb').style.width=p+'%';
  document.getElementById('pbLbl').textContent=l;
  document.getElementById('uprogTitle').textContent=title;
}
function hideUpProg(){setTimeout(()=>document.getElementById('uprog').classList.remove('show'),800);}

// =====================================================
// Modals: New folder / Rename / AddTab
// =====================================================
function showNewFolderModal(){
  modalAction='newFolder';
  document.getElementById('modalTitle').textContent='📁 新しいフォルダ';
  document.getElementById('modalInput').value='新しいフォルダ';
  document.getElementById('extHint').textContent='';
  document.getElementById('modalOverlay').classList.add('show');
  setTimeout(()=>{const i=document.getElementById('modalInput');i.focus();i.select();},80);
}
function showRenameModal(){
  closeCtx();const item=ctxItem;
  modalAction='rename';
  document.getElementById('modalTitle').textContent='✏️ 名前を変更';
  document.getElementById('modalInput').value=item.name;
  document.getElementById('extHint').textContent=item.type==='file'?'拡張子も変更できます':'';
  document.getElementById('modalOverlay').classList.add('show');
  setTimeout(()=>{const i=document.getElementById('modalInput');i.focus();const d=item.name.lastIndexOf('.');i.setSelectionRange(0,d>0?d:item.name.length);},80);
}
function closeModal(){document.getElementById('modalOverlay').classList.remove('show');}

async function confirmModal(){
  const val=document.getElementById('modalInput').value.trim();
  if(!val){showToast('名前を入力してください','error');return;}
  closeModal();

  if(modalAction==='addTab'){
    try {
      const t = await saveUserTab({ name: val });
      tabs.push(t);
      renderTabs(); renderNav();
      openTab(t.id);
      showToast('タブ「'+val+'」を作成しました','success');
    } catch(e){ showToast('タブ作成失敗: '+e.message,'error'); }
    return;
  }
  if(modalAction==='renameTab'){
    try { await renameUserTab(currentCtxTabId, val); showToast('タブ名を変更しました','success'); }
    catch(e){ showToast('タブ名変更失敗: '+e.message,'error'); }
    return;
  }
  if(modalAction==='newFolder'){
    try {
      await api('/api/items/folder', { method: 'POST', body: JSON.stringify({ parentPath: currentPath, name: val }) });
      showToast('フォルダを作成しました','success');loadFiles();
    } catch(e){ showToast(e.message==='duplicate'?'同名のフォルダが存在します':'作成失敗: '+e.message,'error'); }
    return;
  }
  if(modalAction==='rename'){
    const item=ctxItem;
    try {
      await api('/api/items/rename', { method: 'POST', body: JSON.stringify({ path: item.fullPath, newName: val }) });
      showToast('名前を変更しました','success');loadFiles();
    } catch(e){ showToast(e.message==='duplicate'?'既にそのファイルは存在しています。':'変更失敗: '+e.message,'error'); }
  }
}

// =====================================================
// Confirm
// =====================================================
function showConfirm(title,msg,cb,okLbl='削除'){
  confirmCb=cb;
  document.getElementById('confirmTitle').textContent=title;
  document.getElementById('confirmMsg').textContent=msg;
  document.getElementById('confirmOk').textContent=okLbl;
  document.getElementById('confirmOverlay').classList.add('show');
  document.getElementById('confirmOk').onclick=async()=>{closeConfirm();if(confirmCb)await confirmCb();};
}
function closeConfirm(){document.getElementById('confirmOverlay').classList.remove('show');}

// =====================================================
// File operations
// =====================================================
async function dlFile(){
  closeCtx();
  try{
    const url = '/api/items/download?path=' + encodeURIComponent(ctxItem.fullPath);
    const a=document.createElement('a');a.href=url;a.download=ctxItem.name;
    document.body.appendChild(a); a.click(); a.remove();
  }catch(e){showToast('ダウンロードエラー: '+e.message,'error');}
}

async function dlFolderZip(){
  closeCtx();showToast('ZIP作成中...','info');
  try{
    const url = '/api/items/download-zip?path=' + encodeURIComponent(ctxItem.fullPath);
    const a=document.createElement('a');a.href=url;a.download=ctxItem.name+'.zip';
    document.body.appendChild(a); a.click(); a.remove();
    showToast('ZIPダウンロード開始','success');
  }catch(e){showToast('エラー: '+e.message,'error');}
}

async function zipItem(){
  closeCtx();showToast('ZIP圧縮中...','info');
  try{
    await api('/api/items/zip', { method: 'POST', body: JSON.stringify({ path: ctxItem.fullPath }) });
    showToast('ZIP圧縮完了: '+ctxItem.name+'.zip','success');loadFiles();
  }catch(e){showToast('ZIP圧縮エラー: '+(e.message==='duplicate'?'同名ファイルが既に存在します':e.message),'error');}
}

async function unzipItem(){
  closeCtx();showToast('ZIP解凍中...','info');
  try{
    const r = await api('/api/items/unzip', { method: 'POST', body: JSON.stringify({ path: ctxItem.fullPath }) });
    showToast('ZIP解凍完了: '+r.count+'ファイル','success');loadFiles();
  }catch(e){showToast('ZIP解凍エラー: '+e.message,'error');}
}

async function clearFolder(){
  closeCtx();const item=ctxItem;
  showConfirm('フォルダを空にする','"'+item.name+'" の中身をすべて削除しますか？',async()=>{
    try {
      const r = await api('/api/items/clear', { method: 'POST', body: JSON.stringify({ rootPath: item.fullPath }) });
      showToast(r.count+'個のアイテムを削除しました','success');loadFiles();
    } catch(e){ showToast('エラー: '+e.message,'error'); }
  });
}

// =====================================================
// Drag & Drop
// =====================================================
const dropOvl=document.getElementById('dropOverlay');
let dragCnt=0;
document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('dragenter',e=>{
  e.preventDefault();
  if(isTrash(currentPath)||activeTabId===TAB_TRASH||activeTabId==='')return;
  dragCnt++;dropOvl.classList.add('show');
});
document.addEventListener('dragleave',()=>{dragCnt--;if(dragCnt<=0){dragCnt=0;dropOvl.classList.remove('show');}});
document.addEventListener('drop',e=>{
  e.preventDefault();dragCnt=0;dropOvl.classList.remove('show');
  if(isTrash(currentPath)||activeTabId===TAB_TRASH||activeTabId===''){return;}
  if(e.dataTransfer.files.length)handleFileUpload(e.dataTransfer.files);
});

// =====================================================
// Keyboard shortcuts
// =====================================================
document.addEventListener('keydown',async e=>{
  const tag=document.activeElement?.tagName||'';
  const inInput=tag==='INPUT'||tag==='TEXTAREA';
  const CM=e.ctrlKey||e.metaKey;

  if(document.getElementById('modalOverlay').classList.contains('show')){
    if(e.key==='Enter'){e.preventDefault();confirmModal();}
    if(e.key==='Escape'){closeModal();}
    return;
  }
  if(document.getElementById('confirmOverlay').classList.contains('show')){
    if(e.key==='Escape')closeConfirm();return;
  }
  if(document.getElementById('pasteOverlay').classList.contains('show')){
    if(e.key==='Escape')closePasteModal();return;
  }

  const ctxMenuEl=document.getElementById('ctxMenu');
  if(ctxMenuEl.classList.contains('show')){
    if(e.key==='Escape'){closeCtx();return;}
    const items=Array.from(ctxMenuEl.querySelectorAll('.ctx-item'));
    const fi=items.findIndex(i=>i.classList.contains('kfocus'));
    if(e.key==='ArrowDown'){e.preventDefault();items.forEach(i=>i.classList.remove('kfocus'));items[(fi+1)%items.length]?.classList.add('kfocus');return;}
    if(e.key==='ArrowUp'){e.preventDefault();items.forEach(i=>i.classList.remove('kfocus'));items[(fi-1+items.length)%items.length]?.classList.add('kfocus');return;}
    if(e.key==='Enter'){const kf=ctxMenuEl.querySelector('.ctx-item.kfocus');(kf||items[0])?.click();return;}
    return;
  }

  if(CM&&e.key==='f'){e.preventDefault();document.getElementById('searchInput').focus();return;}
  if(e.key==='Escape'){
    if(isSelect)exitSelect();
    else{closeCtx();closePasteModal();}
    return;
  }
  if(inInput)return;

  if(e.altKey&&e.key==='ArrowLeft'){e.preventDefault();navBack();return;}
  if(e.altKey&&e.key==='ArrowRight'){e.preventDefault();navForward();return;}

  if(CM&&e.key==='t'){e.preventDefault();showAddTabModal();return;}

  if(CM&&!e.shiftKey&&e.key==='a'){e.preventDefault();if(!isSelect)enterSelect();selectAll();return;}
  if(CM&&e.shiftKey&&(e.key==='a'||e.key==='A')){e.preventDefault();exitSelect();return;}

  if(CM&&!e.shiftKey&&e.key==='c'){
    e.preventDefault();
    if(isSelect&&selItems.size){batchCopy();return;}
    if(focusedIndex>=0&&filteredFiles[focusedIndex]){ctxItem=filteredFiles[focusedIndex];ctxCopy();}
    return;
  }
  if(CM&&e.key==='v'){e.preventDefault();showPasteModal();return;}
  if(CM&&!e.shiftKey&&e.key==='z'){ e.preventDefault(); await doUndo(); return; }
  if(CM&&!e.shiftKey&&e.key==='x'){
    e.preventDefault();
    if(isSelect&&selItems.size){batchCut();return;}
    if(focusedIndex>=0&&filteredFiles[focusedIndex]){ctxItem=filteredFiles[focusedIndex];ctxCut();}
    return;
  }
  if(CM&&e.key==='y'){ e.preventDefault(); await doRedo(); return; }
  if(CM&&e.shiftKey&&(e.key==='n'||e.key==='N')){
    e.preventDefault();
    if(activeTabId&&!isTrash(currentPath))showNewFolderModal();return;
  }
  if(e.key==='F2'){
    e.preventDefault();
    if(focusedIndex>=0&&filteredFiles[focusedIndex]){ctxItem=filteredFiles[focusedIndex];showRenameModal();}
    return;
  }
  if(e.key==='Delete'&&!e.shiftKey){
    e.preventDefault();
    if(isSelect&&selItems.size){deleteBatch();return;}
    if(focusedIndex>=0&&filteredFiles[focusedIndex]){
      ctxItem=filteredFiles[focusedIndex];
      if(isTrash(currentPath))permDelete();else moveToTrash();
    }
    return;
  }
  if(e.key==='Delete'&&e.shiftKey){
    e.preventDefault();
    if(focusedIndex>=0&&filteredFiles[focusedIndex]){ctxItem=filteredFiles[focusedIndex];permDelete();}
    return;
  }
  if(e.key==='ArrowDown'){
    e.preventDefault();
    const next=Math.min(focusedIndex+1,filteredFiles.length-1);
    if(e.shiftKey){if(!isSelect)enterSelect();if(filteredFiles[next])selItems.add(filteredFiles[next].fullPath);updateSelCount();}
    focusedIndex=next;updateFocusVis();
    document.querySelector(`.file-item[data-idx="${next}"]`)?.scrollIntoView({block:'nearest'});
    return;
  }
  if(e.key==='ArrowUp'){
    e.preventDefault();
    const prev=Math.max(focusedIndex-1,0);
    if(e.shiftKey){if(!isSelect)enterSelect();if(filteredFiles[prev])selItems.add(filteredFiles[prev].fullPath);updateSelCount();}
    focusedIndex=prev;updateFocusVis();
    document.querySelector(`.file-item[data-idx="${prev}"]`)?.scrollIntoView({block:'nearest'});
    return;
  }
  if(e.key==='Enter'){
    if(focusedIndex>=0&&filteredFiles[focusedIndex]&&filteredFiles[focusedIndex].type==='folder')
      navTo(filteredFiles[focusedIndex].fullPath);
    return;
  }
});

// =====================================================
// Batch clipboard ops
// =====================================================
async function batchCopy(){
  if(!selItems.size)return;
  const items=filteredFiles.filter(f=>selItems.has(f.fullPath));
  const total=items.length;
  showUpProg(0,'0 / '+total,'📋 コピー中...');
  let done=0;
  for(const it of items){
    try{ await clipAdd(it,'copy'); }
    catch(e){showToast('"'+it.name+'" コピー失敗: '+e.message,'error');}
    done++;
    showUpProg(Math.round(done/total*100),done+' / '+total,'📋 コピー中...');
  }
  hideUpProg();
  updatePasteBtn();showToast(total+'個をコピーしました','success');exitSelect();
}

async function batchCut(){
  if(!selItems.size)return;
  const items=filteredFiles.filter(f=>selItems.has(f.fullPath));
  const total=items.length;
  showUpProg(0,'0 / '+total,'✂️ 切り取り中...');
  let done=0;
  for(const it of items){
    try{ await clipAdd(it,'cut'); }
    catch(e){showToast('"'+it.name+'" 切り取り失敗: '+e.message,'error');}
    done++;
    showUpProg(Math.round(done/total*100),done+' / '+total,'✂️ 切り取り中...');
  }
  hideUpProg();
  updatePasteBtn();showToast(total+'個を切り取りました（ペースト時に移動確定）','info');exitSelect();
}

// =====================================================
// Session persistence（前回の場所を記録・復元）
// =====================================================
let saveSessionDebounce = null;
function saveSession(){
  clearTimeout(saveSessionDebounce);
  saveSessionDebounce = setTimeout(() => {
    api('/api/state', { method: 'POST', body: JSON.stringify({ activeTabId, currentPath }) }).catch(()=>{});
  }, 300);
}

async function restoreSession(){
  let s;
  try { s = await api('/api/state'); } catch(e) { return false; }
  if(!s||!s.activeTabId)return false;
  const tab=tabs.find(t=>t.id===s.activeTabId);
  if(!tab)return false;
  if(s.activeTabId===''){
    showHome();
    return true;
  }
  activeTabId=s.activeTabId;
  currentPath=(s.currentPath&&(s.currentPath===s.activeTabId||s.currentPath.startsWith(s.activeTabId+'/')))?s.currentPath:s.activeTabId;
  document.getElementById('homeScreen').classList.remove('show');
  document.getElementById('contentArea').classList.add('show');
  document.getElementById('toolbar').style.display='';
  renderTabs();renderNav();
  loadFiles();
  return true;
}

// =====================================================
// Init
// =====================================================
(async()=>{
  try{
    const session = await fetch('/api/session', { credentials: 'include' }).then(r=>r.json());
    if (!session.authenticated) {
      showLoginScreen();
      return;
    }
    showAppScreen(session.user ? await api('/api/auth/me') : {});
    await loadTabs();
    await refreshClipboard();
    renderTabs();
    renderNav();
    const restored=await restoreSession();
    if(!restored)showHome();
  }catch(e){
    console.error(e);
    document.getElementById('loadingEl').innerHTML='<p style="color:var(--danger)">初期化エラー: '+e.message+'</p>';
  }
})();
