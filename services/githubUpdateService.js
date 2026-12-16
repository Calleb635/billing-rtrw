'use strict';

const fs = require('node:fs');
const path = require('node:path');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const backup = require('./backupService');
const { getSetting } = require('../config/settingsManager');
const { logger } = require('../config/logger');
const root = path.resolve(__dirname, '..');
const repository = 'https://github.com/Calleb635/billing-rtrw';
const ref = 'refs/remotes/billing-rtrw/main';
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0',
  PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH };
let updating = false;
let checking;

async function git(args, message = 'Periksa status Git dan izin folder instalasi.') {
  try {
    const result = await execFile('git', args, { cwd: root, env, timeout: 60000, maxBuffer: 4*1024*1024 });
    return result.stdout;
  } catch {
    throw new Error(message);
  }
}

async function inspect() {
  const info = { repository, local:'', remote:'', installed:'—', latest:'—', needsUpdate:false, notes:{} };
  const version = async revision => {
    const value = (await git(['show',revision+':version.txt']).catch(() => '')).trim();
    return value && value.length <= 48 ? value : '—';
  };
  try {
    const folder = (await git(['rev-parse','--show-toplevel'],'Instalasi harus berasal dari git clone.')).trim();
    if (fs.realpathSync(folder) !== fs.realpathSync(root)) throw new Error('Root Git berbeda dari folder billing.');
    if ((await git(['branch','--show-current'])).trim() !== 'main') throw new Error('Cabang instalasi berbeda dari sumber pembaruan. Periksa konfigurasi Git.');
    info.local = (await git(['rev-parse','HEAD'])).trim();
    info.installed = await version(info.local);
    await git(['fetch','--no-tags','--no-recurse-submodules',repository+'.git','+refs/heads/main:'+ref],
      'Gagal memeriksa versi. Periksa koneksi GitHub dan izin Git.');
    info.remote = (await git(['rev-parse',ref])).trim();
    info.latest = await version(info.remote);
    const sameVersionUpdate = info.local !== info.remote && info.installed === info.latest;
    if (!sameVersionUpdate) {
      const raw = await git(['show',info.remote+':release-notes.json']).catch(() => '');
      try {
        const release = JSON.parse(raw);
        if (release.version === info.latest) {
          for (const language of ['id','en']) {
            const notes = release[language];
            if (Array.isArray(notes)) info.notes[language] = notes.filter(n=>typeof n === 'string' && n.trim()).slice(0,5).map(n=>n.slice(0,220));
          }
        }
      } catch { /* Rilis lama belum memiliki catatan terstruktur. */ }
    }
    if (info.local === info.remote) return info;
    await git(['merge-base','--is-ancestor',info.local,info.remote],
      'Riwayat instalasi berbeda. Periksa perubahan lokal sebelum memperbarui.');
    if (!info.notes.id?.length) {
      const summaries = await git(['log','--no-merges','-3','--format=%s',info.local+'..'+info.remote]);
      info.notes.id = summaries.split('\n').filter(Boolean).map(line=>line.slice(0,160));
    }
    info.needsUpdate = true;
  } catch (err) { info.error = err.message; }
  return info;
}

function check() {
  if (!checking) checking = inspect().finally(() => { checking = null; });
  return checking;
}

async function stageDependencies(dir, target) {
  // Install outside the live node_modules tree, before changing HEAD.
  for (const name of ['package.json','package-lock.json']) {
    const contents = await git(['show',target+':'+name]);
    fs.writeFileSync(path.join(dir,name),contents);
  }
  try {
    await execFile('npm',['ci','--omit=dev','--no-audit','--no-fund','--prefer-offline'],{
      cwd: dir, timeout: 600000, env: { ...env, GIT_CONFIG_COUNT:'1',
        GIT_CONFIG_KEY_0:'url.https://github.com/.insteadOf', GIT_CONFIG_VALUE_0:'ssh://git@github.com/' }
    });
    await execFile(process.execPath,['-e',"new (require('./node_modules/better-sqlite3'))(':memory:').close()"],{cwd:dir,env});
  } catch { throw new Error('Instalasi dependensi gagal. Periksa npm, Node.js 24 dan koneksi internet.'); }
}

async function run(expected) {
  if (updating) throw new Error('Update lain sedang berlangsung.');
  updating = true;
  let dir;
  let keep = false;
  try {
    const info = await check();
    if (info.error) throw new Error(info.error);
    if (!info.needsUpdate) return 'Aplikasi sudah terbaru.';
    if (expected && expected !== info.remote) throw new Error('Versi di GitHub telah diperbarui. Periksa kembali sebelum update.');
    const files = (await git(['diff','--no-renames','--name-only','-z',info.local,info.remote])).split('\0').filter(Boolean);
    const auth = path.relative(root,path.resolve(root,getSetting('whatsapp_auth_folder','auth_info_baileys') || 'auth_info_baileys')).split(path.sep).join('/');
    const protectedPaths = ['settings.json','.env','database','database.sqlite','backups','public/uploads','data','logs','auth_info_baileys','.wwebjs_auth','.wwebjs_cache','node_modules',auth].filter(Boolean);
    if (files.some(file => /^database\.sqlite-(wal|shm|journal)$/.test(file) || protectedPaths.some(p => file === p || file.startsWith(p+'/') || p.startsWith(file+'/')))) {
      throw new Error('Update menyentuh konfigurasi atau data runtime. Periksa perubahan secara manual.');
    }
    const deps = files.some(name => ['package.json','package-lock.json','.npmrc'].includes(name));
    const modules = path.join(root,'node_modules');
    if (deps) {
      await git(['diff','--quiet','HEAD','--','package.json','package-lock.json','.npmrc'],
        'Dependensi diubah secara lokal. Periksa git status sebelum update.');
      dir = fs.mkdtempSync(path.join(root,'.update-deps-'));
      await stageDependencies(dir,info.remote);
    }
    const saved = await backup.backupAll();
    if (!saved.success) throw new Error('Backup database atau settings gagal. Update dibatalkan.');
    if ((await git(['rev-parse','HEAD'])).trim() !== info.local || (await git(['branch','--show-current'])).trim() !== 'main') {
      throw new Error('Cabang lokal berubah saat update. Cek versi kembali.');
    }
    const old = dir && path.join(dir,'previous');
    if (deps) {
      fs.renameSync(modules,old);
      keep = true;
    }
    try {
      if (deps) fs.renameSync(path.join(dir,'node_modules'),modules);
      await git(['-c','merge.autoStash=false','merge','--ff-only','--no-overwrite-ignore',info.remote],
        'Git menolak update. Periksa git status untuk konflik lokal. Tidak ada reset paksa.');
    } catch (err) {
      if (deps) {
        if (fs.existsSync(modules)) fs.renameSync(modules,path.join(dir,'node_modules'));
        fs.renameSync(old,modules);
        keep = false;
      }
      throw err;
    }
    keep = false;
    let restart = 'Jalankan ulang aplikasi untuk mengaktifkan pembaruan.';
    if (/^\d+$/.test(process.env.pm_id || '')) {
      const id = process.env.pm_id;
      restart = 'Restart PM2 dijadwalkan. Muat ulang panel dalam beberapa detik.';
      setTimeout(() => {
        const child = require('node:child_process').spawn('pm2',['restart',id], {env,detached:true,stdio:'ignore'});
        child.on('error', err => logger.error('[Update] PM2: '+err.message));
        child.unref();
      }, 2500);
    }
    return 'Pembaruan berhasil. '+(info.latest === '—' ? '' : 'Versi '+info.latest+'. ')+'Cadangan tersimpan. '+restart;
  } finally {
    if (dir && !keep) {
      try { fs.rmSync(dir,{recursive:true,force:true}); } catch { logger.warn('[Update] Periksa folder sementara '+dir); }
    }
    updating = false;
  }
}

module.exports = { check, run };
