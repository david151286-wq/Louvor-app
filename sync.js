/* ------------------------------------------------------------------ *
 *  Sincronização com Firebase                                         *
 *  Firestore (dados em tempo real) + entrar com Google + lista de     *
 *  acesso: só os e-mails liberados pelo administrador entram.         *
 *                                                                     *
 *  Sem chaves em firebase-config.js nada aqui é ligado: o app segue   *
 *  funcionando apenas com os dados deste aparelho.                    *
 * ------------------------------------------------------------------ */

(function () {
  'use strict';

  const CONFIG = Object.assign({}, window.FIREBASE_CONFIG || {});
  const MINISTRY = 'pipq';
  const PROFILE_KEY = 'louveapp.profile';
  const SDK = 'https://www.gstatic.com/firebasejs/10.12.5';

  let F = null;              // módulos do SDK
  let firebaseApp = null;
  let auth = null;
  let firestore = null;
  let listening = false;
  let allowedUnsub = null;
  let unsubs = [];
  const watching = {};

  const bridge = () => window.LouveApp || null;
  const data = () => window.DATA || null;
  const state = () => {
    const app = bridge();
    return app ? app.state : null;
  };

  function configured() {
    return !!(CONFIG.apiKey && CONFIG.projectId && String(CONFIG.apiKey).indexOf('COLE') !== 0);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[c]);
  }

  function readProfile() {
    try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || 'null'); } catch (e) { return null; }
  }

  const api = {
    enabled: false,
    status: 'off',
    error: '',
    uid: null,
    email: '',
    allowed: false,
    isAdmin: false,
    profile: readProfile(),
    allowedList: [],
    displayName: '',
    setupChecked: false,   // já verificamos se o app tem administrador?
    setupNeeded: false,    // ainda não tem nenhum administrador
    signIn: function () {},
    signOut: function () {},
    claimAdmin: function () { return Promise.resolve('Entre com o Google primeiro.'); },
    setPresence: function () {},
    sendMessage: function () {},
    saveSong: function () {},
    watchThread: function () {},
    openPanel: function () { showPanel(); }
  };
  window.LouveSync = api;

  /* ------------------------------------------------------------------ */
  /* estado interno                                                      */
  /* ------------------------------------------------------------------ */

  function refreshAll() {
    const app = bridge();
    if (!app) return;
    const el = document.activeElement;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
    app.refresh();
  }

  function setStatus(status) {
    api.status = status;
    refreshAll();
  }

  function fail(where, err) {
    api.error = where + ': ' + (err && err.message ? err.message : String(err));
    if (window.console) console.warn('[sync]', where, err);
  }

  /* ------------------------------------------------------------------ */
  /* início                                                              */
  /* ------------------------------------------------------------------ */

  async function main() {
    if (!configured()) {
      api.status = 'unconfigured';
      return;
    }
    api.enabled = true;
    setStatus('starting');

    let sdk;
    try {
      sdk = await Promise.all([
        import(SDK + '/firebase-app.js'),
        import(SDK + '/firebase-auth.js'),
        import(SDK + '/firebase-firestore.js')
      ]);
    } catch (err) {
      api.status = 'error';
      fail('carregar Firebase (precisa de internet na primeira vez)', err);
      return;
    }

    const appSdk = sdk[0];
    const authSdk = sdk[1];
    const dbSdk = sdk[2];
    F = { auth: authSdk, db: dbSdk };

    firebaseApp = appSdk.initializeApp(CONFIG);
    auth = authSdk.getAuth(firebaseApp);

    try {
      firestore = dbSdk.initializeFirestore(firebaseApp, {
        localCache: dbSdk.persistentLocalCache({ tabManager: dbSdk.persistentMultipleTabManager() })
      });
    } catch (err) {
      firestore = dbSdk.getFirestore(firebaseApp);
    }

    // volta do login pelo Google (quando o navegador usa redirecionamento)
    try {
      const result = await authSdk.getRedirectResult(auth);
      if (result && result.user) api.status = 'checking';
    } catch (err) {
      if (err && String(err.code || '').indexOf('auth/') === 0) fail('voltar do Google', err);
    }

    authSdk.onAuthStateChanged(auth, (user) => {
      detachAll();
      if (!user || !user.email) {
        api.uid = user ? user.uid : null;
        api.email = '';
        api.allowed = false;
        api.isAdmin = false;
        api.allowedList = [];
        api.error = '';
        api.displayName = '';
        api.setupChecked = false;
        api.setupNeeded = false;
        api.status = 'signedout';
        refreshAll();
        return;
      }
      api.uid = user.uid;
      api.email = String(user.email).toLowerCase();
      api.displayName = user.displayName || user.email;
      api.setupChecked = false;
      api.setupNeeded = false;
      checkAccess();
    });
  }

  /* ------------------------------------------------------------------ */
  /* lista de acesso                                                     */
  /* ------------------------------------------------------------------ */

  async function checkAccess() {
    if (!firestore || !api.email) return;
    setStatus('checking');
    const { doc, getDoc } = F.db;
    let entry = null;
    try {
      const snap = await getDoc(doc(firestore, 'ministries', MINISTRY, 'allowed', api.email));
      if (snap.exists()) entry = snap.data() || {};
    } catch (err) {
      fail('verificar acesso', err);
    }

    if (!entry) {
      api.allowed = false;
      api.isAdmin = false;
      api.setupChecked = false;
      api.status = 'pending';
      refreshAll();
      checkSetup();
      return;
    }

    api.allowed = true;
    api.setupChecked = true;
    api.setupNeeded = false;
    api.isAdmin = entry.admin === true;
    api.error = '';
    if (entry.name && (!api.profile || !api.profile.name)) {
      saveProfileLocal({ id: entry.memberId || '', name: entry.name });
    }
    afterAuth();
  }

  /* ------------------------------------------------------------------ */
  /* primeiro acesso: cadastro do administrador                          */
  /* ------------------------------------------------------------------ */

  // O app guarda uma "trava" em ministries/pipq/meta/setup: ela só existe
  // depois que um administrador se cadastra. Enquanto não existir, a tela
  // de primeiro acesso aparece para quem entrar com o Google. Depois, as
  // regras do Firestore não deixam mais ninguém se declarar administrador.
  let setupBusy = false;

  async function checkSetup() {
    if (!firestore || api.allowed || !api.email || api.setupChecked || setupBusy) return;
    setupBusy = true;
    const { doc, getDoc } = F.db;
    try {
      const snap = await getDoc(doc(firestore, 'ministries', MINISTRY, 'meta', 'setup'));
      api.setupNeeded = !snap.exists();
    } catch (err) {
      api.setupNeeded = false;
      fail('verificar primeiro acesso', err);
    }
    api.setupChecked = true;
    setupBusy = false;
    if (document.querySelector('[data-sync-panel]')) showPanel();
  }

  api.claimAdmin = async function () {
    if (!firestore || !api.uid || !api.email) return 'Entre com o Google primeiro.';
    if (api.allowed) return '';

    const { doc, writeBatch, serverTimestamp } = F.db;
    const name = String(api.displayName || '').trim() || api.email.split('@')[0];
    const batch = writeBatch(firestore);

    // as duas escritas vão juntas: ou o cadastro inteiro acontece, ou nada.
    batch.set(doc(firestore, 'ministries', MINISTRY, 'meta', 'setup'), {
      adminUid: api.uid,
      email: api.email,
      name: name,
      createdAt: serverTimestamp()
    });
    batch.set(doc(firestore, 'ministries', MINISTRY, 'allowed', api.email), {
      email: api.email,
      name: name,
      admin: true,
      createdAt: serverTimestamp()
    });

    try {
      await batch.commit();
    } catch (err) {
      fail('cadastrar administrador', err);
      const code = String((err && err.code) || '');
      if (code.indexOf('permission-denied') >= 0) {
        api.setupChecked = false;
        checkSetup();
        return 'Este app já tem um administrador. Peça para ele liberar o seu e-mail.';
      }
      if (code.indexOf('unavailable') >= 0 || !navigator.onLine) {
        return 'Sem internet agora. Conecte-se e toque de novo.';
      }
      return 'Não consegui concluir o cadastro. Tente de novo em instantes.';
    }

    api.setupNeeded = false;
    api.setupChecked = true;
    await checkAccess();
    return '';
  };

  async function afterAuth() {
    attachListeners();
    if (api.isAdmin) {
      watchAllowed();
      try { await seed(); } catch (err) { fail('enviar dados iniciais', err); }
    }
    setStatus(navigator.onLine ? 'online' : 'offline');
  }

  api.signIn = async function () {
    if (!auth) return;
    const provider = new F.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    api.error = '';
    try {
      await F.auth.signInWithPopup(auth, provider);
    } catch (err) {
      const code = String((err && err.code) || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        try { await F.auth.signInWithRedirect(auth, provider); } catch (err2) { fail('entrar com Google', err2); }
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        fail('entrar com Google (autorize o endereço do app em Authentication > Domínios autorizados no console)', err);
      } else if (code === 'auth/operation-not-allowed') {
        fail('entrar com Google (ative o provedor Google em Authentication no console)', err);
      } else {
        fail('entrar com Google', err);
      }
      refreshAll();
    }
  };

  api.signOut = function () {
    if (!auth) return;
    detachAll();
    F.auth.signOut(auth).catch((err) => fail('sair', err));
  };

  /* ------------------------------------------------------------------ */
  /* administração da lista                                              */
  /* ------------------------------------------------------------------ */

  function watchAllowed() {
    if (!firestore || !api.isAdmin || allowedUnsub) return;
    const { collection, onSnapshot } = F.db;
    allowedUnsub = onSnapshot(collection(firestore, 'ministries', MINISTRY, 'allowed'), (snap) => {
      api.allowedList = snap.docs.map((item) => Object.assign({ id: item.id, email: item.id }, item.data() || {}));
      api.allowedList.sort((a, b) => (String(a.name || a.email)).localeCompare(String(b.name || b.email)));
      refreshAll();
    }, (err) => {
      allowedUnsub = null;
      fail('lista de acesso', err);
    });
  }

  api.addAllowed = async function (email, name) {
    if (!api.isAdmin || !firestore) return 'Apenas administradores liberam acesso.';
    const clean = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return 'Digite um e-mail válido.';
    const { doc, setDoc, serverTimestamp } = F.db;
    try {
      await setDoc(doc(firestore, 'ministries', MINISTRY, 'allowed', clean), {
        email: clean,
        name: String(name || '').trim() || clean.split('@')[0],
        createdAt: serverTimestamp()
      }, { merge: true });
      return '';
    } catch (err) {
      fail('liberar acesso', err);
      return 'Não consegui liberar este e-mail.';
    }
  };

  api.removeAllowed = async function (email) {
    if (!api.isAdmin || !firestore) return 'Apenas administradores removem acesso.';
    const clean = String(email || '').trim().toLowerCase();
    if (!clean || clean === api.email) return 'Você não pode remover o seu próprio acesso.';
    const { doc, deleteDoc } = F.db;
    try {
      await deleteDoc(doc(firestore, 'ministries', MINISTRY, 'allowed', clean));
      return '';
    } catch (err) {
      fail('remover acesso', err);
      return 'Não consegui remover este e-mail.';
    }
  };

  /* ------------------------------------------------------------------ */
  /* dados iniciais (só na primeira vez que o ministério é aberto)       */
  /* ------------------------------------------------------------------ */

  async function seed() {
    const { doc, getDoc, setDoc, collection, addDoc, serverTimestamp } = F.db;
    const metaRef = doc(firestore, 'ministries', MINISTRY);
    const meta = await getDoc(metaRef);
    if (meta.exists() && meta.data().seeded) return;

    const local = data();
    if (!local) return;

    const jobs = [];
    jobs.push(setDoc(metaRef, {
      name: local.ministry.name,
      logoTitle: local.ministry.logoTitle,
      logoSub: local.ministry.logoSub,
      memberLimit: local.ministry.memberLimit,
      teams: local.ministry.teams,
      functions: local.ministry.functions,
      classifications: local.ministry.classifications,
      seeded: true,
      updatedAt: serverTimestamp()
    }, { merge: true }));

    (local.members || []).forEach((member) => {
      jobs.push(setDoc(doc(firestore, 'ministries', MINISTRY, 'members', member.id), {
        name: member.name,
        roles: member.roles || [],
        admin: !!member.admin
      }));
    });

    (local.songs || []).forEach((song) => {
      const copy = Object.assign({}, song);
      delete copy.id;
      jobs.push(setDoc(doc(firestore, 'ministries', MINISTRY, 'songs', song.id), copy));
    });

    (local.notices || []).forEach((notice) => {
      const copy = Object.assign({}, notice);
      delete copy.id;
      jobs.push(setDoc(doc(firestore, 'ministries', MINISTRY, 'notices', notice.id), copy));
    });

    (local.schedules || []).forEach((day) => {
      jobs.push(setDoc(doc(firestore, 'ministries', MINISTRY, 'schedules', day.id), {
        date: day.date,
        services: day.services || []
      }));
    });

    Object.keys(local.threads || {}).forEach((serviceId) => {
      (local.threads[serviceId] || []).forEach((message) => {
        jobs.push(addDoc(collection(firestore, 'ministries', MINISTRY, 'services', serviceId, 'messages'), {
          uid: 'seed',
          author: message.author,
          text: message.text,
          date: message.date,
          time: message.time,
          createdAt: serverTimestamp()
        }));
      });
    });

    await Promise.all(jobs);
  }

  /* ------------------------------------------------------------------ */
  /* leitura em tempo real                                               */
  /* ------------------------------------------------------------------ */

  function detachAll() {
    unsubs.forEach((off) => { try { off(); } catch (e) { /* já desligado */ } });
    unsubs = [];
    Object.keys(watching).forEach((key) => { delete watching[key]; });
    listening = false;
    if (allowedUnsub) { try { allowedUnsub(); } catch (e) { /* já desligado */ } allowedUnsub = null; }
  }

  function attachListeners() {
    if (listening || !firestore) return;
    listening = true;

    const { collection, onSnapshot, doc } = F.db;
    const base = ['ministries', MINISTRY];

    unsubs.push(onSnapshot(collection(firestore, ...base, 'songs'), (snap) => {
      const s = state();
      if (!s || !snap.size) return;
      s.songs = snap.docs.map((item) => Object.assign({ id: item.id }, item.data()));
      const app = bridge();
      if (app) app.save();
      refreshAll();
    }, (err) => fail('músicas', err)));

    unsubs.push(onSnapshot(collection(firestore, ...base, 'members'), (snap) => {
      const s = state();
      const local = data();
      if (!s || !local || !snap.size) return;
      local.members = snap.docs.map((item) => Object.assign({ id: item.id }, item.data()));
      const min = s.ministries.find((item) => item.id === s.current) || s.ministries[0];
      if (min) min.members = local.members.map((item) => item.id);
      const app = bridge();
      if (app) app.save();
      refreshAll();
    }, (err) => fail('membros', err)));

    unsubs.push(onSnapshot(collection(firestore, ...base, 'notices'), (snap) => {
      const local = data();
      if (!local || !snap.size) return;
      const list = snap.docs.map((item) => Object.assign({ id: item.id }, item.data()));
      list.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
      local.notices = list;
      refreshAll();
    }, (err) => fail('avisos', err)));

    unsubs.push(onSnapshot(collection(firestore, ...base, 'schedules'), (snap) => {
      const local = data();
      if (!local || !snap.size) return;
      const list = snap.docs.map((item) => ({
        id: item.id,
        date: item.data().date,
        services: item.data().services || []
      })).filter((day) => !!day.date);
      list.sort((a, b) => (a.date < b.date ? -1 : 1));
      local.schedules = list;
      refreshAll();
    }, (err) => fail('escalas', err)));

    unsubs.push(onSnapshot(collection(firestore, ...base, 'presence'), (snap) => {
      const s = state();
      if (!s) return;
      const counts = {};
      const mine = {};
      snap.forEach((item) => {
        const value = item.data() || {};
        if (!value.serviceId) return;
        counts[value.serviceId] = (counts[value.serviceId] || 0) + 1;
        if (value.uid === api.uid) mine[value.serviceId] = true;
      });
      s.presenceCounts = counts;
      s.presence = mine;
      const app = bridge();
      if (app) app.save();
      refreshAll();
    }, (err) => fail('presenças', err)));

    // mantém o documento do ministério sem erro de leitura
    unsubs.push(onSnapshot(doc(firestore, ...base), () => {}, () => {}));
  }

  /* ------------------------------------------------------------------ */
  /* escrita                                                             */
  /* ------------------------------------------------------------------ */

  api.setPresence = function (serviceId, on) {
    if (!firestore || !api.uid || !api.allowed) return;
    const { doc, setDoc, deleteDoc, serverTimestamp } = F.db;
    const ref = doc(firestore, 'ministries', MINISTRY, 'presence', api.uid + '__' + serviceId);
    const profile = api.profile || { name: 'Membro' };
    const job = on
      ? setDoc(ref, { serviceId: serviceId, uid: api.uid, name: profile.name, at: serverTimestamp() })
      : deleteDoc(ref);
    job.catch((err) => fail('presença', err));
  };

  api.sendMessage = function (serviceId, message) {
    if (!firestore || !api.uid || !api.allowed || !serviceId) return;
    const { collection, addDoc, serverTimestamp } = F.db;
    addDoc(collection(firestore, 'ministries', MINISTRY, 'services', serviceId, 'messages'), {
      uid: api.uid,
      author: message.author || 'Membro',
      text: message.text || '',
      date: message.date || '',
      time: message.time || '',
      createdAt: serverTimestamp()
    }).catch((err) => fail('mensagem', err));
  };

  api.saveSong = function (song) {
    if (!firestore || !api.uid || !api.allowed || !song) return;
    const { doc, setDoc, serverTimestamp } = F.db;
    const copy = Object.assign({}, song);
    delete copy.id;
    copy.updatedAt = serverTimestamp();
    setDoc(doc(firestore, 'ministries', MINISTRY, 'songs', song.id), copy)
      .catch((err) => fail('música', err));
  };

  api.saveSchedule = function (day) {
    if (!firestore || !api.uid || !api.allowed || !day) return;
    const { doc, setDoc, serverTimestamp } = F.db;
    setDoc(doc(firestore, 'ministries', MINISTRY, 'schedules', day.id), {
      date: day.date,
      services: day.services || [],
      updatedAt: serverTimestamp()
    }).catch((err) => fail('escala', err));
  };

  api.watchThread = function (serviceId) {
    if (!firestore || !api.uid || !api.allowed || !serviceId || watching[serviceId]) return;
    watching[serviceId] = true;
    const { collection, onSnapshot, query, orderBy } = F.db;
    const ref = query(
      collection(firestore, 'ministries', MINISTRY, 'services', serviceId, 'messages'),
      orderBy('createdAt', 'asc')
    );
    const off = onSnapshot(ref, (snap) => {
      const s = state();
      const local = data();
      if (!s || !local) return;
      if (!snap.size) return;
      const list = snap.docs.map((item) => {
        const value = item.data() || {};
        return {
          author: value.author || 'Membro',
          date: value.date || '',
          time: value.time || '',
          text: value.text || '',
          mine: value.uid === api.uid
        };
      });
      s.threads[serviceId] = list;
      local.threads[serviceId] = list;
      const app = bridge();
      if (app) app.save();
      refreshAll();
    }, (err) => {
      delete watching[serviceId];
      fail('mensagens', err);
    });
    unsubs.push(off);
  };

  /* ------------------------------------------------------------------ */
  /* perfil (quem é você neste aparelho)                                 */
  /* ------------------------------------------------------------------ */

  function saveProfileLocal(profile) {
    api.profile = profile;
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch (e) { /* modo privado */ }
  }

  function pushProfile(profile) {
    if (!firestore || !api.uid) return;
    const { doc, setDoc, serverTimestamp } = F.db;
    setDoc(doc(firestore, 'users', api.uid), {
      name: profile.name,
      email: api.email,
      memberId: profile.id || '',
      updatedAt: serverTimestamp()
    }, { merge: true }).catch((err) => fail('perfil', err));
  }

  /* ------------------------------------------------------------------ */
  /* painel                                                              */
  /* ------------------------------------------------------------------ */

  const STATUS_TEXT = {
    unconfigured: 'Não configurada',
    off: 'Desligada',
    starting: 'Conectando…',
    checking: 'Verificando seu acesso…',
    signedout: 'Você ainda não entrou',
    pending: 'Aguardando liberação',
    connecting: 'Conectando…',
    online: 'Sincronizada',
    offline: 'Offline — envia quando o sinal voltar',
    error: 'Com erro'
  };

  function showPanel() {
    const app = bridge();
    if (!app) return;
    const local = data() || { members: [] };
    const profile = api.profile;

    let body;

    if (!configured()) {
      body =
        '<p class="muted-note" style="margin-top:0">A sincronização ainda não está ligada. Falta colar as chaves do seu projeto Firebase no arquivo ' +
        '<b style="color:#eef1f7">firebase-config.js</b> — o passo a passo está no guia de instalação que veio junto com o app.</p>' +
        '<p class="muted-note">Enquanto isso, tudo continua salvo neste aparelho e funcionando sem internet.</p>';
    } else {
      body =
        '<p class="muted-note" style="margin-top:0">Status: <b style="color:#eef1f7">' + STATUS_TEXT[api.status] + '</b>' +
        (api.error ? '<br><span style="color:#f0b4a8">' + escapeHtml(api.error) + '</span>' : '') + '</p>';

      if (!api.uid) {
        body +=
          '<p class="muted-note">Entre com a conta Google do ministério para ver as escalas, o repertório e as mensagens da equipe. ' +
          'Só os e-mails liberados pela liderança conseguem acessar.</p>' +
          '<button class="btn" type="button" data-sync="signin">Entrar com Google</button>';
      } else if (!api.allowed) {
        if (!api.setupChecked) {
          body +=
            '<p class="muted-note">Conferindo quem administra este app…</p>';
        } else if (api.setupNeeded) {
          body +=
            '<h4 style="margin:18px 0 6px">Primeiro acesso</h4>' +
            '<p class="muted-note" style="margin-top:0">Este app ainda não tem administrador. ' +
            'Se você é a pessoa que vai cuidar do ministério, cadastre-se agora: a conta ' +
            '<b style="color:#eef1f7">' + escapeHtml(api.email) + '</b> passa a ser a administradora e ' +
            'poderá liberar o acesso de cada pessoa da equipe.</p>' +
            '<p class="muted-note">Este cadastro só pode ser feito <b style="color:#eef1f7">uma vez</b>. ' +
            'Depois disso, ninguém entra sem ser liberado pelo administrador.</p>' +
            '<button class="btn" type="button" data-sync="claim">Cadastrar como administrador</button>' +
            '<p id="setup-error" class="muted-note" style="color:#f0b4a8"></p>';
        } else {
          body +=
            '<p class="muted-note">A conta <b style="color:#eef1f7">' + escapeHtml(api.email) + '</b> ainda não está na lista do ministério. ' +
            'Peça para a liderança liberar este e-mail e abra o app de novo.</p>' +
            '<p class="muted-note">Enquanto isso o app continua funcionando só com o que está salvo neste aparelho.</p>';
        }
        body += '<button class="btn ghost" type="button" data-sync="signout">Entrar com outra conta</button>';
      } else {
        const options = (local.members || []).map((member) =>
          '<option value="' + escapeHtml(member.id) + '"' +
          (profile && profile.id === member.id ? ' selected' : '') + '>' +
          escapeHtml(member.name) + '</option>').join('');

        body +=
          '<p class="muted-note">Conectado como <b style="color:#eef1f7">' + escapeHtml(api.email) + '</b>' +
          (api.isAdmin ? ' · administrador' : '') + '</p>' +
          '<form id="profile-form">' +
            '<label class="field"><span>Quem é você neste aparelho?</span><select name="member">' +
              (options || '<option value="">Membro</option>') +
            '</select></label>' +
            '<button class="btn" type="submit">Salvar meu nome</button>' +
          '</form>' +
          '<p class="muted-note">Escalas, músicas, presenças e mensagens passam a ser compartilhadas com a equipe. ' +
          'Sem internet tudo continua salvo aqui e é enviado quando o sinal voltar.</p>';

        if (api.isAdmin) {
          const rows = (api.allowedList || []).map((entry) =>
            '<div class="allow-row" style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid #1d232c">' +
              '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis">' +
                escapeHtml(entry.name || entry.email) +
                '<br><span class="muted-note" style="margin:0">' + escapeHtml(entry.email) +
                (entry.admin ? ' · admin' : '') + '</span>' +
              '</span>' +
              (entry.email === api.email
                ? '<span class="muted-note" style="margin:0">você</span>'
                : '<button class="btn ghost" type="button" data-sync="remove" data-email="' + escapeHtml(entry.email) + '">Remover</button>') +
            '</div>').join('');

          body +=
            '<h4 style="margin:18px 0 6px">Quem pode entrar</h4>' +
            '<p class="muted-note" style="margin-top:0">Só as contas Google desta lista abrem os dados do ministério.</p>' +
            (rows || '<p class="muted-note">Ninguém além de você ainda.</p>') +
            '<form id="allow-form" style="margin-top:10px">' +
              '<label class="field"><span>E-mail Google da pessoa</span>' +
                '<input type="email" name="email" placeholder="nome@gmail.com" autocomplete="off" required></label>' +
              '<label class="field"><span>Nome (como aparece nas escalas)</span>' +
                '<input type="text" name="name" placeholder="Maria" autocomplete="off"></label>' +
              '<button class="btn" type="submit">Liberar acesso</button>' +
            '</form>' +
            '<p id="allow-error" class="muted-note" style="color:#f0b4a8"></p>';
        }

        body += '<button class="btn ghost" type="button" data-sync="signout">Sair desta conta</button>';
      }
    }

    app.openSheet(
      '<h3 data-sync-panel>Sincronização</h3>' +
      body +
      '<button class="btn ghost" data-action="close-sheet">Fechar</button>'
    );

    const sheet = document.getElementById('sheet');
    if (!sheet) return;

    sheet.addEventListener('click', (event) => {
      const target = event.target.closest('[data-sync]');
      if (!target) return;
      const kind = target.getAttribute('data-sync');
      if (kind === 'signin') { api.signIn(); return; }
      if (kind === 'signout') { api.signOut(); app.closeSheet(); app.toast('Você saiu da conta'); return; }
      if (kind === 'remove') { removeFlow(target.getAttribute('data-email')); }
      if (kind === 'claim') { claimFlow(target); }
    });

    const form = document.getElementById('profile-form');
    if (form) {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const memberId = new FormData(form).get('member');
        const member = (local.members || []).find((item) => item.id === memberId);
        if (!member) return;
        const next = { id: member.id, name: member.name };
        saveProfileLocal(next);
        pushProfile(next);
        app.closeSheet();
        app.toast('Pronto, ' + String(member.name).split(' ')[0]);
        refreshAll();
      });
    }

    const allowForm = document.getElementById('allow-form');
    if (allowForm) {
      allowForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const formData = new FormData(allowForm);
        const button = allowForm.querySelector('button[type="submit"]');
        if (button) { button.disabled = true; button.textContent = 'Liberando…'; }
        const problem = await api.addAllowed(formData.get('email'), formData.get('name'));
        if (!problem) {
          app.toast('Acesso liberado');
          showPanel();
          return;
        }
        const error = document.getElementById('allow-error');
        if (error) error.textContent = problem;
        if (button) { button.disabled = false; button.textContent = 'Liberar acesso'; }
      });
    }
  }

  async function claimFlow(button) {
    const app = bridge();
    if (!app) return;
    if (button) { button.disabled = true; button.textContent = 'Cadastrando…'; }
    const error = document.getElementById('setup-error');
    if (error) error.textContent = '';
    const problem = await api.claimAdmin();
    if (!problem) {
      app.closeSheet();
      app.toast('Pronto, você é o administrador');
      return;
    }
    if (error) error.textContent = problem;
    if (button) { button.disabled = false; button.textContent = 'Cadastrar como administrador'; }
  }

  async function removeFlow(email) {
    const app = bridge();
    if (!app) return;
    const problem = await api.removeAllowed(email);
    if (problem) { app.toast(problem); return; }
    app.toast('Acesso removido');
    showPanel();
  }

  /* ------------------------------------------------------------------ */
  /* rede                                                               */
  /* ------------------------------------------------------------------ */

  window.addEventListener('online', () => { if (api.enabled) setStatus(api.allowed ? 'online' : api.status); });
  window.addEventListener('offline', () => { if (api.enabled && api.allowed) setStatus('offline'); });

  main().catch((err) => {
    api.status = 'error';
    fail('início', err);
  });
})();
