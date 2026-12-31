import fs from 'fs';
import os from 'os';
import path from 'path';
import * as tar from 'tar';

import {
  FOREST_PLUGINS,
  MARKETPLACE_REPO,
  SKILLS_DIR,
  contextFileFor,
  contextFileGroups,
  copyDir,
  detectAgents,
  fetchMarketplace,
  forestBlock,
  hasPluginCli,
  installPlugins,
  installSkills,
  isPluginAgent,
  manifestAgents,
  manifestRefs,
  mergeBlock,
  parseMarketplaceRef,
  readManifest,
  refsAfter,
  removeStaleSkillFiles,
  skillDirEntries,
  upgradePlugins,
  writeManifest,
} from '../../../src/services/skills/skills-manager';

const spawnSync = jest.fn();

jest.mock('child_process', () => ({ spawnSync: (...args) => spawnSync(...args) }));

const httpGet = jest.fn();

jest.mock('superagent', () => ({ get: (...args) => httpGet(...args) }));

// superagent's chain (`get().timeout().responseType()`) resolving to `outcome`, or rejecting with it.
function mockHttp(outcome: { body?: Buffer } | Record<string, unknown>, { fails = false } = {}) {
  httpGet.mockReset();
  httpGet.mockReturnValue({
    timeout: () => ({
      responseType: () => (fails ? Promise.reject(outcome) : Promise.resolve(outcome)),
    }),
  });
}

const setHeader = jest.fn();
const setTimeouts = jest.fn();
const timeouts = { response: 15000, deadline: 30000 };
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });

// superagent's `get().set().timeout()` resolving to a JSON `body`, or rejecting with an error.
function mockJson(body: Record<string, unknown>, { fails = false } = {}) {
  httpGet.mockReset();
  setHeader.mockReset();
  setTimeouts.mockReset();
  setTimeouts.mockImplementation(() => (fails ? Promise.reject(body) : Promise.resolve({ body })));
  setHeader.mockReturnValue({ timeout: setTimeouts });
  httpGet.mockReturnValue({ set: setHeader });
}

// Answers each GitHub API resource of `answers` with its JSON; any other is a 404.
function mockGitHub(answers: Record<string, Record<string, unknown>>) {
  const root = `https://api.github.com/repos/${MARKETPLACE_REPO}/`;
  httpGet.mockReset();
  httpGet.mockImplementation(url => ({
    set: () => ({
      timeout: () => {
        const body = answers[url.replace(root, '')];

        return body ? Promise.resolve({ body }) : Promise.reject(notFound());
      },
    }),
  }));
}

// The temp dir `fetchMarketplace` creates, so a test can check it is gone afterwards.
function spyOnTempDir(): () => string {
  const spy = jest.spyOn(fs, 'mkdtempSync');

  return () => {
    const created = spy.mock.results[0].value as string;
    spy.mockRestore();

    return created;
  };
}

// Every CLI call succeeds, unless `failing` matches the joined args.
function mockCli({ failing = null }: { failing?: RegExp | null } = {}) {
  spawnSync.mockReset();
  spawnSync.mockImplementation((bin, args) => ({
    status: failing && failing.test(args.join(' ')) ? 1 : 0,
    stdout: '',
    stderr: '',
  }));
}

// Run `fn` inside a throwaway temp dir (cwd), restoring + cleaning up afterwards.
// A helper (not a jest hook) — this repo forbids beforeEach/afterEach (jest/no-hooks).
function withTempDir(run: (dir: string) => void): void {
  const previousCwd = process.cwd();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-test-'));
  process.chdir(tmp);
  try {
    run(tmp);
  } finally {
    process.chdir(previousCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// Build a fake extracted marketplace: each plugin ships its skills as SKILL.md dirs, exactly as
// the real bundle does. `deploy-heroku` is in there on purpose — the old curated list excluded it
// while the plugin route shipped it, which is the drift this fixture must be able to catch.
const BUNDLE_SKILLS: Record<string, string[]> = {
  forest: [
    'boot-standalone-agent',
    'deploy-heroku',
    'layout',
    'management',
    'onboard',
    'workflows',
  ],
  'forest-code': ['forest-code', 'forest-legacy'],
  'forest-semantic-layer': ['semantic-layer'],
};

function fakeMarketplace(root: string): string {
  const write = (p: string, c: string) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
  };
  Object.entries(BUNDLE_SKILLS).forEach(([plugin, skills]) =>
    skills.forEach(skill =>
      write(path.join(root, plugin, 'skills', skill, 'SKILL.md'), `# ${skill} skill`),
    ),
  );
  write(path.join(root, 'forest', 'skills', 'layout', 'references', 'a.md'), 'ref a');

  return root;
}

const layoutSkill = path.join(SKILLS_DIR, 'layout', 'SKILL.md');

describe('skills-manager', () => {
  describe('agent families', () => {
    it('routes claude and codex through their plugin CLI, everyone else through file copy', () => {
      expect.assertions(5);
      expect(isPluginAgent('claude')).toBe(true);
      expect(isPluginAgent('codex')).toBe(true);
      expect(isPluginAgent('cursor')).toBe(false);
      expect(isPluginAgent('opencode')).toBe(false);
      expect(isPluginAgent('other')).toBe(false);
    });

    it('maps claude to CLAUDE.md and every other agent to the cross-agent AGENTS.md', () => {
      expect.assertions(4);
      expect(contextFileFor('claude')).toBe('CLAUDE.md');
      expect(contextFileFor('codex')).toBe('AGENTS.md');
      expect(contextFileFor('cursor')).toBe('AGENTS.md');
      expect(contextFileFor('opencode')).toBe('AGENTS.md');
    });

    it('words the context block for the route actually applied', () => {
      expect.assertions(4);
      expect(forestBlock(['claude'])).toContain('`forest` plugin');
      expect(forestBlock(['claude'])).not.toContain(SKILLS_DIR);
      expect(forestBlock(['cursor'])).toContain(SKILLS_DIR);
      expect(forestBlock(['cursor'])).not.toContain('`forest` plugin');
    });

    it('announces the docs MCP only when a plugin agent, which gets it wired, reads the file', () => {
      expect.assertions(3);
      expect(forestBlock(['claude'])).toContain('`forest-docs` MCP');
      expect(forestBlock(['codex', 'cursor'])).toContain('`forest-docs` MCP');
      expect(forestBlock(['cursor', 'opencode'])).not.toContain('MCP');
    });

    it('covers BOTH routes in one block when a single context file serves both', () => {
      expect.assertions(2);
      // AGENTS.md is Codex's (plugin) and Cursor's (copy) alike.
      const block = forestBlock(['codex', 'cursor']);
      expect(block).toContain('`forest` plugin');
      expect(block).toContain(SKILLS_DIR);
    });

    it('groups agents by context file so each file is merged exactly once', () => {
      expect.assertions(3);
      const groups = contextFileGroups(['claude', 'codex', 'cursor', 'opencode']);
      expect([...groups.keys()].sort()).toStrictEqual(['AGENTS.md', 'CLAUDE.md']);
      expect(groups.get('CLAUDE.md')).toStrictEqual(['claude']);
      expect(groups.get('AGENTS.md')).toStrictEqual(['codex', 'cursor', 'opencode']);
    });
  });

  describe('mergeBlock', () => {
    it('creates the file with a delimited Forest block when absent', () => {
      expect.assertions(2);
      withTempDir(() => {
        mergeBlock('CLAUDE.md', 'hello forest');
        const content = fs.readFileSync('CLAUDE.md', 'utf8');
        expect(content).toContain('<!-- forest:begin -->');
        expect(content).toContain('hello forest');
      });
    });

    it('preserves pre-existing user content and appends the block', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.writeFileSync('CLAUDE.md', '# My own notes\n');
        mergeBlock('CLAUDE.md', 'forest block');
        const content = fs.readFileSync('CLAUDE.md', 'utf8');
        expect(content).toContain('# My own notes');
        expect(content).toContain('forest block');
      });
    });

    it('replaces only the Forest block on re-merge, keeping user content', () => {
      expect.assertions(3);
      withTempDir(() => {
        fs.writeFileSync('CLAUDE.md', '# Notes\n');
        mergeBlock('CLAUDE.md', 'version one');
        mergeBlock('CLAUDE.md', 'version two');
        const content = fs.readFileSync('CLAUDE.md', 'utf8');
        expect(content).toContain('# Notes');
        expect(content).toContain('version two');
        expect(content).not.toContain('version one');
      });
    });
  });

  describe('installSkills', () => {
    it('copies the skill bundles into the single cross-agent skills dir', () => {
      expect.assertions(3);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        const { written } = installSkills(root, false, null);
        expect(fs.existsSync(layoutSkill)).toBe(true);
        expect(fs.existsSync(path.join(SKILLS_DIR, 'forest-code', 'SKILL.md'))).toBe(true);
        expect(written).toContain(path.join(SKILLS_DIR, 'layout', 'references', 'a.md'));
      });
    });

    it('never writes into .claude/skills (Claude Code is served by the plugin route)', () => {
      expect.assertions(1);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        installSkills(root, false, null);
        expect(fs.existsSync('.claude')).toBe(false);
      });
    });

    it('ships every skill the plugins carry, so the copy route matches the plugin route', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        installSkills(root, false, null);
        const shipped = fs.readdirSync(SKILLS_DIR).sort();
        expect(shipped).toStrictEqual(Object.values(BUNDLE_SKILLS).flat().sort());
        // The one the old curated list dropped, while `onboard` kept pointing at it.
        expect(shipped).toContain('deploy-heroku');
      });
    });

    it('skips a plugin that carries no skills instead of rejecting it (forest-docs is MCP-only)', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        // forest-docs is in FOREST_PLUGINS but ships no skills/ — that is normal, not an error.
        expect(FOREST_PLUGINS).toContain('forest-docs');
        expect(() => installSkills(root, false, null)).not.toThrow();
      });
    });

    it('throws when the bundle yields no skill at all (marketplace layout moved)', () => {
      expect.assertions(1);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        Object.keys(BUNDLE_SKILLS).forEach(plugin =>
          fs.rmSync(path.join(root, plugin, 'skills'), { recursive: true, force: true }),
        );
        expect(() => installSkills(root, false, null)).toThrow(
          /No skills found in the marketplace/,
        );
      });
    });

    it('never destroys a user file sitting where a skill dir belongs', () => {
      expect.assertions(3);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(SKILLS_DIR, { recursive: true });
        fs.writeFileSync(path.join(SKILLS_DIR, 'layout'), 'a file, not a dir — and mine');
        const { written, skipped } = installSkills(root, false, null);
        expect(fs.readFileSync(path.join(SKILLS_DIR, 'layout'), 'utf8')).toBe(
          'a file, not a dir — and mine',
        );
        expect(skipped).toContain(path.join(SKILLS_DIR, 'layout'));
        expect(written).not.toContain(layoutSkill);
      });
    });

    it('does not let --force overwrite files no previous run wrote', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(SKILLS_DIR, 'layout'), { recursive: true });
        fs.writeFileSync(layoutSkill, 'my own skill');
        // --force with NO previous manifest: nothing is managed, so nothing may be overwritten.
        const { skipped } = installSkills(root, true, null);
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('my own skill');
        expect(skipped).toContain(layoutSkill);
      });
    });

    it('refuses to write through a symlinked ancestor of the skills dir', () => {
      expect.assertions(2);
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-outside-'));
      try {
        withTempDir(dir => {
          const root = fakeMarketplace(path.join(dir, 'src'));
          // `.agents` points elsewhere: mkdirSync -r would follow it and write outside the project.
          fs.symlinkSync(outside, '.agents');
          expect(() => installSkills(root, false, null)).toThrow(/symlinked directory/);
          expect(fs.readdirSync(outside)).toStrictEqual([]);
        });
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('refuses a symlinked <plugin>/skills root (crafted-marketplace ancestor escape)', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(dir, 'host', 'private'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'host', 'private', 'SKILL.md'), 'local secret');
        fs.rmSync(path.join(root, 'forest-code', 'skills'), { recursive: true, force: true });
        fs.symlinkSync(path.join(dir, 'host'), path.join(root, 'forest-code', 'skills'));
        const { written } = installSkills(root, false, null);
        expect(fs.existsSync(path.join(SKILLS_DIR, 'private'))).toBe(false);
        expect(written.every(f => !f.includes('private'))).toBe(true);
      });
    });

    it('ignores a stray directory that carries no SKILL.md', () => {
      expect.assertions(1);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(root, 'forest', 'skills', 'not-a-skill'), { recursive: true });
        installSkills(root, false, null);
        expect(fs.existsSync(path.join(SKILLS_DIR, 'not-a-skill'))).toBe(false);
      });
    });

    it('skips an already-installed skill unless force is set', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        const { written: first } = installSkills(root, false, null);
        fs.writeFileSync(layoutSkill, 'edited');
        installSkills(root, false, first); // no force → keep edit
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('edited');
        installSkills(root, true, first); // force → overwrite a file we wrote before
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('# layout skill');
      });
    });

    it('reports the files of a pre-existing user skill dir as kept, and nothing that is not on disk', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(SKILLS_DIR, 'layout'), { recursive: true });
        fs.writeFileSync(layoutSkill, 'my own skill');
        const { skipped } = installSkills(root, false, null);
        expect(skipped).toContain(layoutSkill);
        // The bundle's other layout file is absent here, so it is nobody's version to keep.
        expect(skipped).not.toContain(path.join(SKILLS_DIR, 'layout', 'references', 'a.md'));
      });
    });

    it('restores a skill file the user deleted on a re-run without force, keeping other edits', () => {
      expect.assertions(3);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        const { written: first } = installSkills(root, false, null);
        const reference = path.join(SKILLS_DIR, 'layout', 'references', 'a.md');
        fs.writeFileSync(reference, 'edited');
        fs.rmSync(layoutSkill);
        const { written } = installSkills(root, false, first);
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('# layout skill');
        expect(fs.readFileSync(reference, 'utf8')).toBe('edited');
        expect(written).toContain(layoutSkill);
      });
    });

    it('does not blame the marketplace when every skill dir is already on disk', () => {
      expect.assertions(1);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        installSkills(root, false, null);
        // A teammate's clone: the skills are committed, the manifest is not.
        expect(() => installSkills(root, false, null)).not.toThrow();
      });
    });

    it('claims nothing on a first run over a pre-existing user skill dir', () => {
      expect.assertions(2);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(SKILLS_DIR, 'layout'), { recursive: true });
        fs.writeFileSync(layoutSkill, 'my own skill');
        const { written } = installSkills(root, false, null); // first run: no manifest
        expect(written).not.toContain(layoutSkill); // never recorded as managed…
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('my own skill'); // …and untouched
      });
    });

    it('does not overwrite a user-authored file that collides with a bundle path, even with force', () => {
      expect.assertions(3);
      withTempDir(dir => {
        const root = fakeMarketplace(path.join(dir, 'src'));
        fs.mkdirSync(path.join(SKILLS_DIR, 'layout'), { recursive: true });
        fs.writeFileSync(layoutSkill, 'my own skill');
        // A previous run managed another skill, so the manifest exists but never claimed this file.
        const previous = [path.join(SKILLS_DIR, 'onboard', 'SKILL.md')];
        const { written, skipped } = installSkills(root, true, previous);
        expect(fs.readFileSync(layoutSkill, 'utf8')).toBe('my own skill');
        expect(skipped).toContain(layoutSkill);
        expect(written).not.toContain(layoutSkill);
      });
    });
  });

  describe('copyDir', () => {
    it('replaces a destination symlink instead of following it (no writes outside the project)', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('src-skill', { recursive: true });
        fs.writeFileSync('src-skill/SKILL.md', 'new content');
        fs.writeFileSync('outside.md', 'protected');
        fs.mkdirSync('dest', { recursive: true });
        fs.symlinkSync(path.resolve('outside.md'), 'dest/SKILL.md'); // planted link to a file outside
        copyDir('src-skill', 'dest');
        expect(fs.readFileSync('outside.md', 'utf8')).toBe('protected'); // link target untouched
        expect(fs.readFileSync('dest/SKILL.md', 'utf8')).toBe('new content'); // real file written in place
      });
    });

    it('skips a symlink in the SOURCE bundle (never copies through it)', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('src-skill', { recursive: true });
        fs.writeFileSync('src-skill/SKILL.md', 'real');
        fs.writeFileSync('secret.txt', 'private'); // a file the crafted symlink would point at
        fs.symlinkSync(path.resolve('secret.txt'), 'src-skill/leak');
        const { written } = copyDir('src-skill', 'dest');
        expect(fs.existsSync('dest/leak')).toBe(false); // symlink entry skipped, not followed
        expect(written).toStrictEqual([path.join('dest', 'SKILL.md')]); // only the real file copied
      });
    });

    it('refuses a SOURCE dir that is itself a symlink (crafted-marketplace escape)', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('host-dir', { recursive: true });
        fs.writeFileSync('host-dir/private.txt', 'local secret');
        fs.symlinkSync(path.resolve('host-dir'), 'src-link'); // the skill dir IS a symlink
        const { written } = copyDir('src-link', 'dest');
        expect(written).toStrictEqual([]); // nothing copied
        expect(fs.existsSync('dest/private.txt')).toBe(false); // host file not exfiltrated
      });
    });

    it('reports an unmanaged destination file as skipped instead of overwriting it', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('src-skill', { recursive: true });
        fs.writeFileSync('src-skill/SKILL.md', 'incoming');
        fs.mkdirSync('dest', { recursive: true });
        fs.writeFileSync('dest/SKILL.md', 'mine');
        const { written, skipped } = copyDir('src-skill', 'dest', () => false);
        expect(written).toStrictEqual([]);
        expect(skipped).toStrictEqual([path.join('dest', 'SKILL.md')]);
      });
    });
  });

  describe('symlink-safe writes', () => {
    it('mergeBlock replaces a symlinked context file instead of following it', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.writeFileSync('outside.md', 'protected');
        fs.symlinkSync(path.resolve('outside.md'), 'CLAUDE.md');
        mergeBlock('CLAUDE.md', 'forest');
        expect(fs.readFileSync('outside.md', 'utf8')).toBe('protected');
        expect(fs.lstatSync('CLAUDE.md').isSymbolicLink()).toBe(false);
      });
    });

    it('writeManifest does not write through a symlinked .forest dir', () => {
      expect.assertions(1);
      withTempDir(() => {
        fs.mkdirSync('outside-dir');
        fs.symlinkSync(path.resolve('outside-dir'), '.forest');
        writeManifest({ ref: 'main', installedAt: 'x', agents: ['cursor'], files: [] });
        expect(fs.existsSync('outside-dir/skills-manifest.json')).toBe(false);
      });
    });
  });

  describe('skillDirEntries', () => {
    it('keeps only entries under the skills dir (normalized), dropping context files', () => {
      expect.assertions(1);
      expect(
        skillDirEntries([
          '.agents/skills/layout/SKILL.md',
          '.agents\\skills\\onboard\\SKILL.md', // windows-style separators
          'AGENTS.md',
          'CLAUDE.md',
        ]),
      ).toStrictEqual(['.agents/skills/layout/SKILL.md', '.agents\\skills\\onboard\\SKILL.md']);
    });
  });

  describe('removeStaleSkillFiles', () => {
    it('removes a previously-installed file that is gone upstream', () => {
      expect.assertions(2);
      withTempDir(() => {
        const stale = path.join(SKILLS_DIR, 'layout', 'stale.md');
        fs.mkdirSync(path.dirname(stale), { recursive: true });
        fs.writeFileSync(stale, 'old');
        const removed = removeStaleSkillFiles([stale], [path.join(SKILLS_DIR, 'layout/fresh.md')]);
        expect(removed).toStrictEqual([stale]);
        expect(fs.existsSync(stale)).toBe(false);
      });
    });

    it('keeps files still produced by the current run', () => {
      expect.assertions(2);
      withTempDir(() => {
        const kept = path.join(SKILLS_DIR, 'layout', 'SKILL.md');
        fs.mkdirSync(path.dirname(kept), { recursive: true });
        fs.writeFileSync(kept, 'current');
        const removed = removeStaleSkillFiles([kept], [kept]);
        expect(removed).toStrictEqual([]);
        expect(fs.existsSync(kept)).toBe(true);
      });
    });

    it('refuses a manifest entry escaping the skills dir via ..', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.writeFileSync('victim.md', 'protected');
        const removed = removeStaleSkillFiles([path.join(SKILLS_DIR, '..', '..', 'victim.md')], []);
        expect(removed).toStrictEqual([]);
        expect(fs.existsSync('victim.md')).toBe(true);
      });
    });

    it('refuses to delete through a skill dir symlinked at another directory INSIDE the project', () => {
      expect.assertions(2);
      withTempDir(() => {
        // The classic near-miss: the link target stays under the project root, so a project-root
        // containment check would authorise deleting straight through it.
        fs.mkdirSync('src', { recursive: true });
        fs.writeFileSync('src/index.ts', 'application code');
        fs.mkdirSync(SKILLS_DIR, { recursive: true });
        fs.symlinkSync(path.resolve('src'), path.join(SKILLS_DIR, 'layout'));
        const removed = removeStaleSkillFiles([path.join(SKILLS_DIR, 'layout', 'index.ts')], []);
        expect(removed).toStrictEqual([]);
        expect(fs.readFileSync('src/index.ts', 'utf8')).toBe('application code');
      });
    });

    it('prunes an entry written with Windows separators when running on Unix', () => {
      expect.assertions(2);
      withTempDir(() => {
        const stale = path.join(SKILLS_DIR, 'layout', 'stale.md');
        fs.mkdirSync(path.dirname(stale), { recursive: true });
        fs.writeFileSync(stale, 'old');
        // A manifest written on Windows: comparing on normalized paths is not enough, the
        // existence check and the deletion must act on the normalized form too.
        const removed = removeStaleSkillFiles(['.agents\\skills\\layout\\stale.md'], []);
        expect(removed).toStrictEqual([stale]);
        expect(fs.existsSync(stale)).toBe(false);
      });
    });

    it('refuses to delete through a symlinked skills dir pointing outside the project', () => {
      expect.assertions(2);
      // The link target must live OUTSIDE the project root, or it is legitimately in scope.
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-outside-'));
      const victim = path.join(outside, 'victim.md');
      fs.writeFileSync(victim, 'protected');
      try {
        withTempDir(() => {
          fs.mkdirSync(path.dirname(SKILLS_DIR), { recursive: true });
          fs.symlinkSync(outside, SKILLS_DIR);
          const removed = removeStaleSkillFiles([path.join(SKILLS_DIR, 'victim.md')], []);
          expect(removed).toStrictEqual([]);
          expect(fs.existsSync(victim)).toBe(true);
        });
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });

    it('ignores manifest entries that no longer exist on disk', () => {
      expect.assertions(1);
      withTempDir(() => {
        expect(removeStaleSkillFiles([path.join(SKILLS_DIR, 'ghost.md')], [])).toStrictEqual([]);
      });
    });
  });

  describe('plugin route', () => {
    it('adds the marketplace at project scope then installs every Forest plugin (Claude Code)', () => {
      expect.assertions(3);
      mockCli();
      const { installed, failed } = installPlugins('claude');
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        ['plugin', 'marketplace', 'add', MARKETPLACE_REPO, '--scope', 'project'],
        expect.anything(),
      );
      expect(installed).toStrictEqual(FOREST_PLUGINS);
      expect(failed).toStrictEqual([]);
    });

    it('installs the Semantic Layer plugin with the other Forest plugins (Claude Code)', () => {
      expect.assertions(1);
      mockCli();
      installPlugins('claude');
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        ['plugin', 'install', 'forest-semantic-layer@forest-admin-ai', '--scope', 'project'],
        expect.anything(),
      );
    });

    it('uses codex own verbs (`plugin add`, no project scope) and passes a non-default ref', () => {
      expect.assertions(2);
      mockCli();
      installPlugins('codex', 'v1.2.3');
      expect(spawnSync).toHaveBeenCalledWith(
        'codex',
        ['plugin', 'marketplace', 'add', MARKETPLACE_REPO, '--ref', 'v1.2.3'],
        expect.anything(),
      );
      expect(spawnSync).toHaveBeenCalledWith(
        'codex',
        ['plugin', 'add', `${FOREST_PLUGINS[0]}@forest-admin-ai`, '--json'],
        expect.anything(),
      );
    });

    it('pins Claude Code to a non-default ref via the git-URL form', () => {
      expect.assertions(1);
      mockCli();
      installPlugins('claude', 'v1.2.3');
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        [
          'plugin',
          'marketplace',
          'add',
          `https://github.com/${MARKETPLACE_REPO}.git#v1.2.3`,
          '--scope',
          'project',
        ],
        expect.anything(),
      );
    });

    it('throws without installing anything when the marketplace cannot be added', () => {
      expect.assertions(2);
      mockCli({ failing: /marketplace add/ });
      expect(() => installPlugins('claude')).toThrow(/marketplace add` failed/);
      expect(spawnSync).toHaveBeenCalledTimes(1); // no install attempted
    });

    it('reports a single failing plugin without losing the others', () => {
      expect.assertions(2);
      mockCli({ failing: new RegExp(`install ${FOREST_PLUGINS[1]}@`) });
      const { installed, failed } = installPlugins('claude');
      expect(failed).toStrictEqual([FOREST_PLUGINS[1]]);
      expect(installed).toStrictEqual(
        FOREST_PLUGINS.filter(plugin => plugin !== FOREST_PLUGINS[1]),
      );
    });

    it('pulls the Claude Code catalog, then installs and updates every plugin at project scope', () => {
      expect.assertions(3);
      mockCli();
      const { installed } = upgradePlugins('claude');
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        ['plugin', 'marketplace', 'update', 'forest-admin-ai'],
        expect.anything(),
      );
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        ['plugin', 'update', `${FOREST_PLUGINS[0]}@forest-admin-ai`, '--scope', 'project'],
        expect.anything(),
      );
      expect(installed).toStrictEqual(FOREST_PLUGINS);
    });

    it('reports a Claude Code plugin whose update fails as not refreshed', () => {
      expect.assertions(1);
      mockCli({ failing: new RegExp(`update ${FOREST_PLUGINS[1]}@`) });
      expect(upgradePlugins('claude').failed).toStrictEqual([FOREST_PLUGINS[1]]);
    });

    it('throws when the Claude Code catalog cannot be pulled', () => {
      expect.assertions(1);
      mockCli({ failing: /marketplace update/ });
      expect(() => upgradePlugins('claude')).toThrow(/marketplace update` failed/);
    });

    it('keeps the re-install path for Codex', () => {
      expect.assertions(1);
      mockCli();
      upgradePlugins('codex');
      expect(spawnSync).toHaveBeenCalledWith(
        'codex',
        ['plugin', 'add', `${FOREST_PLUGINS[0]}@forest-admin-ai`, '--json'],
        expect.anything(),
      );
    });

    it.each([
      ['a name that reads like a short commit', '2024'],
      ['a name that reads like a longer commit', '20260101'],
      ['a full commit SHA', 'a0a505f3c1d2a0a505f3c1d2a0a505f3c1d2a0a5'],
    ])('leaves %s to Claude Code, which knows what it can clone', (_, ref) => {
      expect.assertions(1);
      mockCli();
      installPlugins('claude', ref);
      expect(spawnSync).toHaveBeenCalledWith(
        'claude',
        [
          'plugin',
          'marketplace',
          'add',
          `https://github.com/${MARKETPLACE_REPO}.git#${ref}`,
          '--scope',
          'project',
        ],
        expect.anything(),
      );
    });

    const acceptedByClaude =
      'Claude Code takes a branch, a tag or, in recent versions, a full 40-character commit SHA as --ref.';

    it.each(['4e47', '4e47ac5'])(
      'says what Claude Code takes when it cannot clone the commit "%s"',
      ref => {
        expect.assertions(2);
        mockCli({ failing: /marketplace add/ });
        expect(() => installPlugins('claude', ref)).toThrow(acceptedByClaude);
        expect(spawnSync).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['claude', 'v1'],
      ['codex', '4e47ac5'],
    ] as const)('keeps the plain failure for %s with "%s"', (agent, ref) => {
      expect.assertions(2);
      mockCli({ failing: /marketplace add/ });
      expect(() => installPlugins(agent, ref)).toThrow(/marketplace add` failed/);
      expect(() => installPlugins(agent, ref)).not.toThrow(acceptedByClaude);
    });

    it('gives an agent CLI a finite time, shorter for the version check', () => {
      expect.assertions(2);
      mockCli();
      installPlugins('claude');
      expect(spawnSync).toHaveBeenCalledWith('claude', expect.any(Array), {
        encoding: 'utf8',
        timeout: 120_000,
      });
      hasPluginCli('claude');
      expect(spawnSync).toHaveBeenLastCalledWith('claude', ['--version'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
    });

    it('says which CLI call stalled when it runs out of time', () => {
      expect.assertions(1);
      spawnSync.mockReset();
      spawnSync.mockReturnValue({
        error: Object.assign(new Error('spawnSync claude ETIMEDOUT'), { code: 'ETIMEDOUT' }),
      });
      expect(() => installPlugins('claude')).toThrow(
        `\`claude plugin marketplace add ${MARKETPLACE_REPO} --scope project\` did not answer within 120s.`,
      );
    });

    it('reports a missing CLI rather than throwing', () => {
      expect.assertions(1);
      spawnSync.mockReset();
      spawnSync.mockReturnValue({ error: new Error('spawn claude ENOENT') });
      expect(hasPluginCli('claude')).toBe(false);
    });
  });

  describe('detectAgents', () => {
    it('detects agents from the marks they leave in a repo', () => {
      expect.assertions(2);
      mockCli({ failing: /--version/ }); // no agent CLI on this machine
      withTempDir(() => {
        fs.mkdirSync('.cursor');
        fs.writeFileSync('opencode.json', '{}');
        const detected = detectAgents();
        expect(detected).toContain('cursor');
        expect(detected).toContain('opencode');
      });
    });

    it('lets a repo signal win over an installed CLI, so a machine with every agent does not pre-check them all', () => {
      expect.assertions(1);
      mockCli(); // claude AND codex both answer --version on this machine
      withTempDir(() => {
        fs.mkdirSync('.cursor');
        // Only what this repo actually uses — not everything the developer happens to have.
        expect(detectAgents()).toStrictEqual(['cursor']);
      });
    });

    it('falls back to the installed CLIs when the repo carries no signal at all', () => {
      expect.assertions(1);
      mockCli();
      withTempDir(() => {
        expect(detectAgents()).toStrictEqual(['claude', 'codex']);
      });
    });

    it('returns nothing in a bare repo with no agent CLI installed', () => {
      expect.assertions(1);
      mockCli({ failing: /--version/ });
      withTempDir(() => {
        expect(detectAgents()).toStrictEqual([]);
      });
    });
  });

  describe('manifestAgents', () => {
    it('reads a manifest with no agents field as a copy-route install', () => {
      expect.assertions(1);
      expect(manifestAgents({ ref: 'main', installedAt: 'x', files: [] })).toStrictEqual(['other']);
    });

    it('reads an empty agents list as no agent, not as a copy-route install', () => {
      expect.assertions(1);
      expect(
        manifestAgents({ ref: 'main', installedAt: 'x', agents: [], files: [] }),
      ).toStrictEqual([]);
    });
  });

  describe('per-agent refs', () => {
    it('reads a manifest with no refs as every agent installed from its ref', () => {
      expect.assertions(1);
      expect(
        manifestRefs({ ref: 'v1', installedAt: 'x', agents: ['claude', 'cursor'], files: [] }),
      ).toStrictEqual({ claude: 'v1', cursor: 'v1' });
    });

    it('moves only the refreshed agents, and every copy agent once the shared dir is re-copied', () => {
      expect.assertions(2);
      const previous = { claude: 'v1', cursor: 'v1', opencode: 'v1' };
      expect(refsAfter(previous, ['claude'], ['claude', 'cursor', 'opencode'], 'v2')).toStrictEqual(
        {
          claude: 'v2',
          cursor: 'v1',
          opencode: 'v1',
        },
      );
      expect(refsAfter(previous, ['cursor'], ['claude', 'cursor', 'opencode'], 'v2')).toStrictEqual(
        {
          claude: 'v1',
          cursor: 'v2',
          opencode: 'v2',
        },
      );
    });
  });

  describe('parseMarketplaceRef', () => {
    const expected = `--ref must be a branch name, a tag name or a commit SHA of ${MARKETPLACE_REPO}, such as main.`;
    const sha = 'a0a505f3c1d2a0a505f3c1d2a0a505f3c1d2a0a5';

    it.each([
      'main',
      'feature/deploy-targets',
      'v2.1.0',
      'build+1@next',
      'été',
      'pull-requests',
      'feature/pull/1',
      'v2-gamma',
      'abc',
    ])('keeps the branch or tag name "%s" without any request', async ref => {
      expect.assertions(2);
      httpGet.mockReset();
      await expect(parseMarketplaceRef(ref)).resolves.toBe(ref);
      expect(httpGet).not.toHaveBeenCalled();
    });

    it.each([
      '',
      '@',
      'a..b',
      'a%b',
      'a?b',
      'a#b',
      'a b',
      'a\tb',
      'a\\b',
      'a~1',
      'a^0',
      'a:b',
      'a*',
      'a[b',
      'a@{1}',
      '-a',
      '+a',
      '/a',
      'a/',
      'a//b',
      '.a',
      'a/.b',
      'a.',
      'a.lock',
      'a.lock/b',
      'pull/1/head',
      'refs/pull/1/head',
      'refs/other/a',
      'refs/heads/main',
      'refs/tags/v1',
    ])('refuses "%s" without any request', async ref => {
      expect.assertions(2);
      httpGet.mockReset();
      await expect(parseMarketplaceRef(ref)).rejects.toThrow(expected);
      expect(httpGet).not.toHaveBeenCalled();
    });

    it.each([
      ['identical', sha],
      ['behind', sha],
      ['behind', sha.slice(0, 7)],
      ['behind', sha.slice(0, 4)],
      ['behind', sha.toUpperCase()],
    ])('keeps a commit that is %s to main (%s)', async (status, ref) => {
      expect.assertions(4);
      mockJson({ status });
      await expect(parseMarketplaceRef(ref)).resolves.toBe(ref);
      expect(httpGet).toHaveBeenCalledWith(
        `https://api.github.com/repos/${MARKETPLACE_REPO}/compare/main...${ref}`,
      );
      // GitHub's API answers 403 to a request that has none.
      expect(setHeader).toHaveBeenCalledWith('User-Agent', 'forest-cli');
      expect(setTimeouts).toHaveBeenCalledWith(timeouts);
    });

    it.each(['ahead', 'diverged'])('refuses a commit that is %s from main', async status => {
      expect.assertions(1);
      mockGitHub({ [`compare/main...${sha}`]: { status } });
      await expect(parseMarketplaceRef(sha)).rejects.toThrow(
        `Commit "${sha}" is not on the main branch of ${MARKETPLACE_REPO}. Check the --ref value.`,
      );
    });

    it.each(['heads', 'tags'])(
      'keeps a name that reads like a commit when it is one of the %s',
      async kind => {
        expect.assertions(1);
        mockGitHub({
          'compare/main...2024': { status: 'ahead' },
          [`git/ref/${kind}/2024`]: { ref: `refs/${kind}/2024` },
        });
        await expect(parseMarketplaceRef('2024')).resolves.toBe('2024');
      },
    );

    it('refuses a commit GitHub does not know', async () => {
      expect.assertions(1);
      mockJson({ status: 404 }, { fails: true });
      await expect(parseMarketplaceRef(sha)).rejects.toThrow(
        `Commit "${sha}" is not on the main branch of ${MARKETPLACE_REPO}. Check the --ref value.`,
      );
    });

    it.each([
      [
        "GitHub's explanation",
        {
          status: 403,
          message: 'Forbidden',
          response: { body: { message: 'API rate limit exceeded' } },
        },
        'API rate limit exceeded',
      ],
      ['the network error', { message: 'socket hang up' }, 'socket hang up'],
    ])('refuses a commit it could not look up, with %s', async (_, error, cause) => {
      expect.assertions(1);
      mockJson(error, { fails: true });
      await expect(parseMarketplaceRef(sha)).rejects.toThrow(
        `Could not check --ref "${sha}" on GitHub: ${cause}. Retry later, or pass --ref main.`,
      );
    });
  });

  describe('parseMarketplaceRef, with a name that ends like a commit', () => {
    const name = 'fix/add-gaffe';

    it.each([
      ['branch', [`git/ref/heads/${name}`]],
      ['tag', [`git/ref/heads/${name}`, `git/ref/tags/${name}`]],
    ])('keeps it when it is a %s', async (_, resources) => {
      expect.assertions(2);
      mockGitHub({ [resources[resources.length - 1]]: { ref: name } });
      await expect(parseMarketplaceRef(name)).resolves.toBe(name);
      expect(httpGet.mock.calls).toStrictEqual(
        resources.map(resource => [`https://api.github.com/repos/${MARKETPLACE_REPO}/${resource}`]),
      );
    });

    it.each([name, 'v1-2-gABCDEF0'])('refuses "%s" when it is neither', async ref => {
      expect.assertions(1);
      mockGitHub({});
      await expect(parseMarketplaceRef(ref)).rejects.toThrow(
        `--ref must be a branch name, a tag name or a commit SHA of ${MARKETPLACE_REPO}, such as main.`,
      );
    });
  });

  describe('fetchMarketplace', () => {
    const archive = `https://codeload.github.com/${MARKETPLACE_REPO}/tar.gz`;

    // `answers` maps each archive URL to its outcome; any other URL is a 404.
    function mockArchives(answers: Record<string, unknown>) {
      httpGet.mockReset();
      setTimeouts.mockReset();
      httpGet.mockImplementation(url => {
        setTimeouts.mockReturnValue({
          responseType: () =>
            url in answers ? Promise.resolve(answers[url]) : Promise.reject(notFound()),
        });

        return { timeout: setTimeouts };
      });
    }

    function marketplaceArchive(): Buffer {
      const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-tarball-'));
      try {
        fs.mkdirSync(path.join(staging, 'ai-marketplace-x'));
        const tgz = path.join(staging, 'bundle.tgz');
        tar.c({ gzip: true, file: tgz, cwd: staging, sync: true }, ['ai-marketplace-x']);

        return fs.readFileSync(tgz);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }

    const sha = 'a0a505f3c1d2a0a505f3c1d2a0a505f3c1d2a0a5';

    it.each([
      ['a branch', 'main', ['refs/heads/main']],
      ['a branch with a slash', 'feature/a', ['refs/heads/feature/a']],
      ['a branch with special characters', 'a+b/é', ['refs/heads/a%2Bb/%C3%A9']],
      ['a tag, after looking for a branch', 'v1', ['refs/heads/v1', 'refs/tags/v1']],
      ['a commit', sha, [sha]],
      ['an abbreviated commit', sha.slice(0, 4), [sha.slice(0, 4)]],
    ])('downloads %s', async (_, ref, paths) => {
      expect.assertions(3);
      const urls = paths.map(name => `${archive}/${name}`);
      mockArchives({ [urls[urls.length - 1]]: { body: marketplaceArchive() } });
      const { root, cleanup } = await fetchMarketplace(ref);
      cleanup();
      expect(path.basename(root)).toBe('ai-marketplace-x');
      expect(httpGet.mock.calls).toStrictEqual(urls.map(url => [url]));
      expect(setTimeouts.mock.calls).toStrictEqual(urls.map(() => [timeouts]));
    });

    it('requests nothing when the name does not survive as a URL path', async () => {
      expect.assertions(2);
      mockArchives({});
      await expect(fetchMarketplace('./a')).rejects.toThrow(
        `--ref must be a branch name, a tag name or a commit SHA of ${MARKETPLACE_REPO}, such as main.`,
      );
      expect(httpGet).not.toHaveBeenCalled();
    });

    it('names the --ref when the marketplace has no such ref, and removes its temp dir', async () => {
      expect.assertions(3);
      mockArchives({});
      const tempDir = spyOnTempDir();
      await expect(fetchMarketplace('nope')).rejects.toThrow(
        `Forest marketplace ref "nope" not found in ${MARKETPLACE_REPO}. Check the --ref value.`,
      );
      expect(httpGet.mock.calls).toStrictEqual([
        [`${archive}/refs/heads/nope`],
        [`${archive}/refs/tags/nope`],
      ]);
      expect(fs.existsSync(tempDir())).toBe(false);
    });

    it('names the --ref of a missing commit after a single request', async () => {
      expect.assertions(2);
      mockArchives({});
      await expect(fetchMarketplace(sha)).rejects.toThrow(
        `Forest marketplace ref "${sha}" not found in ${MARKETPLACE_REPO}. Check the --ref value.`,
      );
      expect(httpGet.mock.calls).toStrictEqual([[`${archive}/${sha}`]]);
    });

    it('does not look for a tag when the branch request fails for another reason', async () => {
      expect.assertions(2);
      mockHttp({ status: 500, message: 'Internal Server Error' }, { fails: true });
      await expect(fetchMarketplace('v1')).rejects.toThrow(
        `Could not fetch the Forest marketplace (${MARKETPLACE_REPO}): Internal Server Error`,
      );
      expect(httpGet).toHaveBeenCalledTimes(1);
    });

    it('says the connection timed out when the fetch times out', async () => {
      expect.assertions(1);
      mockHttp({ timeout: 15000 }, { fails: true });
      await expect(fetchMarketplace()).rejects.toThrow(
        'Timed out reaching the Forest marketplace — check your connection and retry.',
      );
    });

    it('reports any other fetch failure with its cause', async () => {
      expect.assertions(1);
      mockHttp({ message: 'socket hang up' }, { fails: true });
      await expect(fetchMarketplace()).rejects.toThrow(
        `Could not fetch the Forest marketplace (${MARKETPLACE_REPO}): socket hang up`,
      );
    });

    it('rejects a tarball without the marketplace root, and removes its temp dir', async () => {
      expect.assertions(2);
      const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-tarball-'));
      try {
        fs.mkdirSync(path.join(staging, 'unrelated'));
        fs.writeFileSync(path.join(staging, 'unrelated', 'file'), 'x');
        const tgz = path.join(staging, 'bundle.tgz');
        tar.c({ gzip: true, file: tgz, cwd: staging, sync: true }, ['unrelated']);
        mockHttp({ body: fs.readFileSync(tgz) });
        const tempDir = spyOnTempDir();
        await expect(fetchMarketplace()).rejects.toThrow(
          'Could not extract the marketplace tarball.',
        );
        expect(fs.existsSync(tempDir())).toBe(false);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    });
  });

  describe('manifest', () => {
    it('round-trips ref, agents and files', () => {
      expect.assertions(1);
      withTempDir(() => {
        const manifest = {
          ref: 'main',
          installedAt: '2026-01-01T00:00:00.000Z',
          agents: ['claude', 'cursor'],
          files: [layoutSkill],
        };
        writeManifest(manifest);
        expect(readManifest()).toStrictEqual(manifest);
      });
    });

    it('reads a malformed manifest as absent rather than crashing callers', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('.forest', { recursive: true });
        fs.writeFileSync('.forest/skills-manifest.json', '{ not json');
        expect(readManifest()).toBeNull();
        fs.writeFileSync('.forest/skills-manifest.json', '{}'); // valid JSON, wrong shape
        expect(readManifest()).toBeNull();
      });
    });

    it('normalizes a non-array `agents` away so callers never call .filter on it', () => {
      expect.assertions(2);
      withTempDir(() => {
        fs.mkdirSync('.forest', { recursive: true });
        fs.writeFileSync(
          '.forest/skills-manifest.json',
          JSON.stringify({ ref: 'main', installedAt: 'x', agents: {}, files: [] }),
        );
        const manifest = readManifest();
        // Still a usable manifest — `files` is what makes it valid — with `agents` neutralised.
        expect(manifest?.files).toStrictEqual([]);
        expect(manifest?.agents).toBeUndefined();
      });
    });
  });
});
