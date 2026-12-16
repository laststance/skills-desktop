import { describe, expect, test } from 'vitest'

import {
  AGENT_DEFINITIONS,
  AGENT_IDS,
  GSTACK_BADGE_AGENT_IDS,
  GSTACK_REPOSITORY_URL,
  MARKDOWN_PREVIEW_MODE_KEY,
  UNIVERSAL_AGENT_IDS,
} from './constants'

describe('AGENT_DEFINITIONS', () => {
  test('never collides two agents on the same app-state id', () => {
    // Arrange
    const ids = AGENT_DEFINITIONS.map((a) => a.id)
    // Act
    const uniqueIdCount = new Set(ids).size
    // Assert
    expect(uniqueIdCount).toBe(ids.length)
  })

  test('never collides two agents on the same --agent CLI flag', () => {
    // Arrange
    const cliIds = AGENT_DEFINITIONS.map((a) => a.cliId)
    // Act
    const uniqueCliIdCount = new Set(cliIds).size
    // Assert
    expect(uniqueCliIdCount).toBe(cliIds.length)
  })

  test('installs Windsurf skills under .codeium/windsurf to match the skills CLI globalSkillsDir', () => {
    // Arrange / Act
    const windsurf = AGENT_DEFINITIONS.find((a) => a.id === 'windsurf')
    // Assert
    expect(windsurf).toBeDefined()
    expect(windsurf!.installDir).toBe('.codeium/windsurf')
  })

  test('keeps every install target inside a dot-prefixed home subdir', () => {
    // Arrange / Act / Assert
    for (const agent of AGENT_DEFINITIONS) {
      expect(agent.installDir.startsWith('.')).toBe(true)
    }
  })

  test('keeps every scan target inside a dot-prefixed home subdir', () => {
    // scanDir is required on every entry (no optional fallback). New
    // agents added via a Skills CLI sync must declare scanDir explicitly,
    // which forces consideration of universal-source aliasing.
    // Arrange / Act / Assert
    for (const agent of AGENT_DEFINITIONS) {
      expect(agent.scanDir.startsWith('.')).toBe(true)
    }
  })

  test('keeps shared/universal agents pointed at the CLI globalSkillsDir parents', () => {
    // Arrange / Act
    const cline = AGENT_DEFINITIONS.find((a) => a.id === 'cline')
    const warp = AGENT_DEFINITIONS.find((a) => a.id === 'warp')
    const amp = AGENT_DEFINITIONS.find((a) => a.id === 'amp')
    const opencode = AGENT_DEFINITIONS.find((a) => a.id === 'opencode')
    const deepAgents = AGENT_DEFINITIONS.find((a) => a.id === 'deepagents')
    const replit = AGENT_DEFINITIONS.find((a) => a.id === 'replit')
    const droid = AGENT_DEFINITIONS.find((agent) => agent.id === 'droid')
    const kilo = AGENT_DEFINITIONS.find((agent) => agent.id === 'kilo')

    // Assert
    expect(cline?.installDir).toBe('.agents')
    expect(warp?.installDir).toBe('.agents')
    expect(amp?.installDir).toBe('.config/agents')
    expect(opencode?.installDir).toBe('.config/opencode')
    expect(deepAgents?.installDir).toBe('.deepagents/agent')
    expect(replit?.installDir).toBe('.config/agents')
    // Universal membership does not replace an agent's own global directory.
    expect(droid?.installDir).toBe('.factory')
    expect(droid?.scanDir).toBe('.factory')
    expect(kilo?.installDir).toBe('.kilo')
    expect(kilo?.scanDir).toBe('.kilo')
  })

  // Regression guard for the v0.13.0 cascade. Every agent whose installDir
  // points at the universal source (~/.agents/skills) must declare a
  // divergent scanDir; otherwise the scanner surfaces every source skill as
  // that agent's "local skills". Kimi (migrated in CLI 1.5.10), Loaf, and Zed
  // joined Cline/Warp/Dexto in this universal-source group; Sarvam Code follows
  // the same guard in the CLI v1.6.0 sync.
  test('does not surface the whole universal source as an individual agent local skill directory', () => {
    // Arrange / Act
    const cline = AGENT_DEFINITIONS.find((a) => a.id === 'cline')
    const warp = AGENT_DEFINITIONS.find((a) => a.id === 'warp')
    const dexto = AGENT_DEFINITIONS.find((a) => a.id === 'dexto')
    const kimiCli = AGENT_DEFINITIONS.find((a) => a.id === 'kimi-cli')
    const loaf = AGENT_DEFINITIONS.find((a) => a.id === 'loaf')
    const zed = AGENT_DEFINITIONS.find((a) => a.id === 'zed')
    const codex = AGENT_DEFINITIONS.find((agent) => agent.id === 'codex')
    const fx = AGENT_DEFINITIONS.find((agent) => agent.id === 'fx')
    const pi = AGENT_DEFINITIONS.find((agent) => agent.id === 'pi')
    const sarvamCode = AGENT_DEFINITIONS.find(
      (agent) => agent.id === 'sarvam-code',
    )
    const zencoder = AGENT_DEFINITIONS.find((agent) => agent.id === 'zencoder')

    // Assert
    expect(cline?.installDir).toBe('.agents')
    expect(cline?.scanDir).toBe('.cline')
    expect(codex?.installDir).toBe('.agents')
    expect(codex?.scanDir).toBe('.codex')
    expect(warp?.installDir).toBe('.agents')
    expect(warp?.scanDir).toBe('.warp')
    expect(dexto?.installDir).toBe('.agents')
    expect(dexto?.scanDir).toBe('.dexto')
    expect(fx?.installDir).toBe('.agents')
    expect(fx?.scanDir).toBe('.fx')
    expect(kimiCli?.installDir).toBe('.agents')
    expect(kimiCli?.scanDir).toBe('.kimi')
    expect(loaf?.installDir).toBe('.agents')
    expect(loaf?.scanDir).toBe('.loaf')
    expect(pi?.installDir).toBe('.agents')
    expect(pi?.scanDir).toBe('.pi/agent')
    expect(zed?.installDir).toBe('.agents')
    expect(zed?.scanDir).toBe('.zed')
    expect(sarvamCode?.installDir).toBe('.agents')
    expect(sarvamCode?.scanDir).toBe('.sarvam-code')
    expect(zencoder?.installDir).toBe('.agents')
    expect(zencoder?.scanDir).toBe('.zencoder')
  })

  test('points Antigravity and Antigravity CLI at the shared ~/.gemini/config/skills global dir (CLI 1.11.0)', () => {
    // Arrange / Act
    const antigravity = AGENT_DEFINITIONS.find(
      (agent) => agent.id === 'antigravity',
    )
    const antigravityCli = AGENT_DEFINITIONS.find(
      (agent) => agent.id === 'antigravity-cli',
    )

    // Assert
    expect(antigravity?.installDir).toBe('.gemini/config')
    expect(antigravity?.scanDir).toBe('.gemini/config')
    expect(antigravityCli?.installDir).toBe('.gemini/config')
    expect(antigravityCli?.scanDir).toBe('.gemini/config')
  })

  test('exposes every community agent added in CLI v1.5.5', () => {
    // Act
    const ids = AGENT_DEFINITIONS.map((a) => a.id)
    // Assert
    expect(ids).toContain('aider-desk')
    expect(ids).toContain('codearts-agent')
    expect(ids).toContain('codemaker')
    expect(ids).toContain('codestudio')
    expect(ids).toContain('devin')
    expect(ids).toContain('dexto')
    expect(ids).toContain('forgecode')
    expect(ids).toContain('hermes-agent')
    expect(ids).toContain('rovodev')
    expect(ids).toContain('tabnine-cli')
  })

  test('exposes every community agent added in CLI v1.5.10', () => {
    // Act
    const ids = AGENT_DEFINITIONS.map((a) => a.id)
    // Assert
    expect(ids).toContain('antigravity-cli')
    expect(ids).toContain('astrbot')
    expect(ids).toContain('autohand-code')
    expect(ids).toContain('inference-sh')
    expect(ids).toContain('jazz')
    expect(ids).toContain('lingma')
    expect(ids).toContain('loaf')
    expect(ids).toContain('moxby')
    expect(ids).toContain('ona')
    expect(ids).toContain('qoder-cn')
    expect(ids).toContain('reasonix')
    expect(ids).toContain('terramind')
    expect(ids).toContain('tinycloud')
    expect(ids).toContain('zed')
  })

  test('exposes the ZCode community agent added in CLI v1.5.16', () => {
    // Act
    const zcode = AGENT_DEFINITIONS.find((a) => a.id === 'zcode')
    // Assert — own home dir (~/.zcode/skills), so no universal-source scanDir divergence
    expect(zcode?.cliId).toBe('zcode')
    expect(zcode?.installDir).toBe('.zcode')
    expect(zcode?.scanDir).toBe('.zcode')
  })

  test('exposes the four community agents added through CLI v1.5.23 with their upstream paths', () => {
    // Arrange / Act
    const addedAgents = [
      'grok',
      'kimchi',
      'minimax-code',
      'posit-assistant',
    ].map((id) => AGENT_DEFINITIONS.find((agent) => agent.id === id))

    // Assert
    expect(addedAgents).toEqual([
      {
        id: 'grok',
        cliId: 'grok',
        name: 'Grok Build',
        installDir: '.grok',
        scanDir: '.grok',
      },
      {
        id: 'kimchi',
        cliId: 'kimchi',
        name: 'Kimchi',
        installDir: '.config/kimchi/harness',
        scanDir: '.config/kimchi/harness',
      },
      {
        id: 'minimax-code',
        cliId: 'minimax-code',
        name: 'MiniMax Code',
        installDir: '.minimax',
        scanDir: '.minimax',
      },
      {
        id: 'posit-assistant',
        cliId: 'posit-assistant',
        name: 'Posit Assistant',
        installDir: '.posit/assistant',
        scanDir: '.posit/assistant',
      },
    ])
  })

  test('maps Kimi internal id to the renamed kimi-code-cli CLI flag (1.5.10 rename)', () => {
    // The CLI renamed the --agent value to 'kimi-code-cli' and moved it to the
    // universal source. Internal id stays 'kimi-cli' so persisted Redux state
    // survives; only the cliId tracks upstream.
    // Arrange / Act
    const kimiCli = AGENT_DEFINITIONS.find((a) => a.id === 'kimi-cli')
    // Assert
    expect(kimiCli?.cliId).toBe('kimi-code-cli')
    expect(kimiCli?.installDir).toBe('.agents')
    expect(kimiCli?.scanDir).toBe('.kimi')
  })
})

describe('AGENT_IDS', () => {
  test('exposes a non-empty agent-id tuple so the settings z.enum always has at least one member', () => {
    // The module guards AGENT_DEFINITIONS against being accidentally emptied
    // before deriving AGENT_IDS, because z.enum(AGENT_IDS) in the settings IPC
    // schema requires a non-empty tuple. If a refactor emptied the source
    // array, the module would throw at load and break every IPC consumer.
    // Arrange / Act / Assert
    expect(AGENT_IDS.length).toBeGreaterThan(0)
    expect(AGENT_IDS).toContain('claude-code')
  })
})

describe('UNIVERSAL_AGENT_IDS', () => {
  test('lists only agents that exist in AGENT_DEFINITIONS', () => {
    // Arrange
    const allIds = AGENT_DEFINITIONS.map((a) => a.id)
    // Act / Assert
    for (const id of UNIVERSAL_AGENT_IDS) {
      expect(allIds).toContain(id)
    }
  })

  test('treats the upstream global shared-source agents as Universal and excludes Replit and Antigravity', () => {
    // Arrange / Act / Assert
    expect(UNIVERSAL_AGENT_IDS).toContain('amp')
    expect(UNIVERSAL_AGENT_IDS).toContain('cline')
    expect(UNIVERSAL_AGENT_IDS).toContain('codex')
    expect(UNIVERSAL_AGENT_IDS).toContain('cursor')
    expect(UNIVERSAL_AGENT_IDS).toContain('deepagents')
    expect(UNIVERSAL_AGENT_IDS).toContain('dexto')
    expect(UNIVERSAL_AGENT_IDS).toContain('droid')
    expect(UNIVERSAL_AGENT_IDS).toContain('firebender')
    expect(UNIVERSAL_AGENT_IDS).toContain('fx')
    expect(UNIVERSAL_AGENT_IDS).toContain('gemini-cli')
    expect(UNIVERSAL_AGENT_IDS).toContain('github-copilot')
    expect(UNIVERSAL_AGENT_IDS).toContain('goose')
    expect(UNIVERSAL_AGENT_IDS).toContain('kilo')
    expect(UNIVERSAL_AGENT_IDS).toContain('kimi-cli')
    expect(UNIVERSAL_AGENT_IDS).toContain('loaf')
    expect(UNIVERSAL_AGENT_IDS).toContain('opencode')
    expect(UNIVERSAL_AGENT_IDS).toContain('pi')
    expect(UNIVERSAL_AGENT_IDS).toContain('sarvam-code')
    expect(UNIVERSAL_AGENT_IDS).toContain('warp')
    expect(UNIVERSAL_AGENT_IDS).toContain('zed')
    expect(UNIVERSAL_AGENT_IDS).toContain('zencoder')
    expect(UNIVERSAL_AGENT_IDS).not.toContain('replit')
    // Antigravity sets globalReadsCanonical: false in CLI 1.11.0; it reads only
    // ~/.gemini/config/skills globally and needs its own symlink.
    expect(UNIVERSAL_AGENT_IDS).not.toContain('antigravity')
    expect(UNIVERSAL_AGENT_IDS).not.toContain('antigravity-cli')
  })
})

describe('GSTACK constants', () => {
  test('badges only agents that exist in AGENT_DEFINITIONS', () => {
    // Arrange
    const allIds = AGENT_DEFINITIONS.map((a) => a.id)
    // Act / Assert
    for (const id of GSTACK_BADGE_AGENT_IDS) {
      expect(allIds).toContain(id)
    }
  })

  test('links the gstack badge to the canonical GitHub repository', () => {
    // Arrange / Act / Assert
    expect(GSTACK_REPOSITORY_URL).toBe('https://github.com/garrytan/gstack')
  })
})

describe('localStorage keys', () => {
  test('keeps the Markdown preview mode key stable across releases', () => {
    // Arrange / Act / Assert — the literal is a cross-release storage
    // contract: renaming it orphans every user's persisted preview-mode
    // preference with no migration, so pin the exact string.
    expect(MARKDOWN_PREVIEW_MODE_KEY).toBe(
      'skills-desktop:markdown-preview-mode',
    )
  })
})
