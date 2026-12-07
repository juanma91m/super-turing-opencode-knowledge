import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveReader, searchArguments } from '../reader.mjs';
import { ENGRAM_READERS, ENGRAM_TOOLS, READER_DENIED } from '../../engram-config.mjs';

const entry = fileURLToPath(new URL('../reader.mjs', import.meta.url));
const owner = fileURLToPath(new URL('../../../', import.meta.url));
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readers = ['mem_context', 'mem_current_project', 'mem_doctor', 'mem_get_observation', 'mem_search', 'mem_suggest_topic_key'];
const python = process.env.KNOWLEDGE_TEST_QDRANT_PYTHON;
const core = process.env.KNOWLEDGE_TEST_CORE;
const engram = process.env.KNOWLEDGE_TEST_ENGRAM;

test('explicit reader catalog preserves the six tools and five OpenCode reader denies', () => {
  assert.deepEqual([...ENGRAM_READERS].sort(), readers);
  assert.deepEqual([...READER_DENIED], [
    'engram_mem_save', 'engram_mem_session_summary', 'engram_mem_update',
    'engram_mem_judge', 'engram_mem_review',
  ]);
  assert.equal(new Set([...ENGRAM_READERS.map(name => `engram_${name}`), ...READER_DENIED]).size, ENGRAM_TOOLS.length);
});

test('only literal, bounded corpus query arguments are accepted', () => {
  assert.deepEqual(searchArguments({ query: '--db-path', project: '--model', limit: 2 }),
    ['--query=--db-path', '--project=--model', '--limit=2']);
  for (const args of [{ query: '' }, { query: 'a\0b' }, { query: 'x', limit: 11 },
    { query: 'x', collection: 'other' }, { query: 'x', db_path: '/tmp/elsewhere' },
    { query: 'x', embedding_backend: 'other' }, { query: 'x', command: 'delete' }]) {
    assert.equal(searchArguments(args), undefined);
  }
});

test('native Engram and Qdrant fixtures: queries, denied writes and tool discovery in all three CLIs', { skip: !python || !core || !engram }, async t => {
  const scratch = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(scratch, 'cross-cli-synthetic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tempHome = path.join(root, 'install');
  const workspace = path.join(root, 'workspace');
  const generation = path.join(root, 'release');
  const profile = path.join(generation, 'profiles/private');
  const config = path.join(profile, 'home/.config/opencode');
  const scripts = path.join(config, 'scripts');
  const pyModules = path.join(root, 'modules');
  const cli = path.join(tempHome, '.opencode/bin/engram');
  const launcher = path.join(tempHome, '.opencode/bin/opencode');
  const install = path.join(tempHome, '.local/state/opencode-stack/install');
  const db = path.join(tempHome, '.engram');
  const corpus = path.join(root, 'corpus');
  const env = { HOME: tempHome, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1' };
  const mkdir = dir => fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const write = (file, value) => fs.writeFileSync(file, value, { mode: 0o600 });
  const json = (file, value) => write(file, JSON.stringify(value));
  const run = (command, args, options = {}) => {
    const result = spawnSync(command, args, { cwd: workspace, env, encoding: 'utf8', timeout: 35_000, ...options });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout;
  };
  for (const p of [workspace, scripts, pyModules, path.dirname(cli), install, db]) mkdir(p);
  write(path.join(root, '.cross-cli-synthetic'), 'fixture only\n');
  fs.copyFileSync(engram, cli);
  fs.chmodSync(cli, 0o700);
  run(cli, ['save', 'farol violeta', 'La pista de memoria es farol violeta.', '--project', 'synthetic-fixture']);
  assert(fs.existsSync(path.join(db, 'engram.db')));
  write(launcher, 'Synthetic install receipt only; not executable\n');
  json(path.join(install, 'current.json'), { kind: 'opencode-stack-managed-generation', generation, entrySHA256: hash(launcher) });
  json(path.join(generation, 'complete.json'), { kind: 'data-preserving-update-complete', entry: launcher, version: '2.4.2' });

  for (const name of ['knowledge_search.sh', 'knowledge_store.py']) {
    fs.copyFileSync(path.join(owner, 'scripts', name), path.join(scripts, name));
    fs.chmodSync(path.join(scripts, name), 0o600);
  }
  write(path.join(scripts, 'knowledge_env.sh'), `export PYTHONPATH=${JSON.stringify(pyModules)}
export QDRANT_LOCAL_PATH=${JSON.stringify(corpus)}
export OPENCODE_KNOWLEDGE_COLLECTION=step1_fixture
knowledge_require_python() { printf '%s\\n' ${JSON.stringify(python)}; }
knowledge_script_py() { printf '%s\\n' ${JSON.stringify(path.join(scripts, 'knowledge_store.py'))}; }
knowledge_lock_file() { printf '%s\\n' ${JSON.stringify(path.join(root, 'locks/qdrant.lock'))}; }
knowledge_embedding_backend() { printf '%s\\n' fastembed; }
knowledge_embedding_model() { printf '%s\\n' fixture; }
knowledge_ollama_base_url() { printf '%s\\n' http://127.0.0.1:11434; }
`);
  // Real local Qdrant; deterministic vectors instead of a service, model or download.
  write(path.join(pyModules, 'fastembed.py'), `class Vector(list):
    def tolist(self): return list(self)
class TextEmbedding:
    def __init__(self, **kwargs): pass
    def embed(self, texts):
        return [Vector([1.0, 0.0]) for _ in texts]
`);
  const counts = `import sys
from qdrant_client import QdrantClient, models
c = QdrantClient(path=sys.argv[1])
if sys.argv[2] == 'seed':
    c.create_collection(collection_name='step1_fixture', vectors_config=models.VectorParams(size=2, distance=models.Distance.COSINE))
    c.upsert(collection_name='step1_fixture', points=[models.PointStruct(id=1, vector=[1.0,0.0], payload={'title':'Mapa sintético','text':'La pista de corpus es mapa turquesa.','scope':'project','project':'synthetic-fixture','source_id':'fixture-source'})])
assert c.retrieve(collection_name='step1_fixture', ids=[1])[0].payload['text'] == 'La pista de corpus es mapa turquesa.'
print(c.count(collection_name='step1_fixture').count)
c.close()
`;
  assert.equal(run(python, ['-c', counts, corpus, 'seed']).trim(), '1');
  const pins = Object.fromEntries(['knowledge_search.sh', 'knowledge_store.py', 'knowledge_env.sh']
    .map(name => { const file = path.join(scripts, name); return [file, hash(file)]; }));
  json(path.join(config, 'opencode.json'), {
    plugins: [path.join(profile, 'bundle/knowledge/v2/plugins/engram'),
      { package: path.join(profile, 'bundle/knowledge/v2/plugins/runtime-env'),
        options: { runtimeEnvironment: { HOME: tempHome, PATH: '/usr/bin:/bin' } } },
      { package: path.join(profile, 'bundle/core/general/plugins/access'), options: { pinned: pins } }],
    mcp: { servers: { engram: { type: 'local', disabled: false, cwd: tempHome,
      command: [cli, 'mcp', '--tools=mem_save,mem_review,' + readers.join(',')], environment: { HOME: tempHome } } } },
  });
  fs.chmodSync(cli, 0o770);
  await assert.rejects(resolveReader(tempHome, core, 'engram'), /not writable by others/);
  fs.chmodSync(cli, 0o700);
  const specs = {};
  for (const [kind, tools] of [['engram', readers], ['qdrant', ['knowledge_search']]]) {
    specs[kind] = { command: process.execPath, args: [entry, kind, tempHome, core, workspace], tools };
    const client = new Client({ name: 'knowledge-fixture-test', version: '1.0.0' });
    try {
      await client.connect(new StdioClientTransport({ ...specs[kind], cwd: workspace, env, stderr: 'pipe' }));
      assert.deepEqual((await client.listTools()).tools.map(x => x.name).sort(), tools);
      const call = (name, args = {}) => client.callTool({ name, arguments: args });
      const good = kind === 'engram'
        ? await call('mem_search', { query: 'farol violeta', project: 'synthetic-fixture' })
        : await call('knowledge_search', { query: 'mapa', project: 'synthetic-fixture', scope: 'project', limit: 1 });
      assert(!good.isError, JSON.stringify(good));
      assert.match(JSON.stringify(good.content), kind === 'engram' ? /farol violeta/ : /mapa turquesa/);
      for (const name of ['mem_save', 'mem_update', 'mem_delete', 'mem_review', 'mem_judge', 'mem_session_summary', 'knowledge_store', 'knowledge_index', 'knowledge_delete']) {
        let denied;
        try { denied = (await call(name, { title: 'no debe persistir', content: 'centinela' })).isError === true; }
        catch (error) { denied = /not found|unknown tool/i.test(error.message); }
        assert(denied, `${kind} did not refuse ${name}`);
      }
      if (kind === 'qdrant') assert.equal((await call('knowledge_search', { query: 'mapa', db_path: root })).isError, true);
    } finally { await client.close(); }
  }
  assert.equal(run(python, ['-c', counts, corpus, 'count']).trim(), '1');
  assert.doesNotMatch(run(cli, ['search', 'centinela', '--project', 'synthetic-fixture']), /no debe persistir/);
  const manifest = path.join(root, 'catalog.json');
  json(manifest, specs);
  const result = run('/usr/bin/python3', [path.join(core, 'v2/testing/check-adapter-base.py'),
    '--scratch', scratch, '--synthetic-catalog', manifest, '--bin-dir', process.env.KNOWLEDGE_TEST_BIN_DIR ?? path.join(os.homedir(), '.local/bin')]);
  for (const client of ['codex', 'claude', 'agy']) assert(result.includes(`${client}: discovered 7 approved tools in 2 MCP servers`));
  console.log(result.trim());
  fs.appendFileSync(path.join(scripts, 'knowledge_search.sh'), '\n# changed fixture\n');
  await assert.rejects(resolveReader(tempHome, core, 'qdrant'), /integrity pin/);
});
