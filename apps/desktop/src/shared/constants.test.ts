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

  test('keeps showing existing Devin Desktop links after its installs moved to the universal source', () => {
    // Arrange / Act
    const devinDesktop = AGENT_DEFINITIONS.find((a) => a.id === 'windsurf')
    // Assert
    expect(devinDesktop?.name).toBe('Devin Desktop')
    expect(devinDesktop?.installDir).toBe('.agents')
    expect(devinDesktop?.scanDir).toBe('.codeium/windsurf')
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

  test('links skills into the own folder of agents that never read ~/.agents/skills globally', () => {
    // Arrange / Act
    const claudeCode = AGENT_DEFINITIONS.find((a) => a.id === 'claude-code')
    const continueAgent = AGENT_DEFINITIONS.find((a) => a.id === 'continue')
    const cortex = AGENT_DEFINITIONS.find((a) => a.id === 'cortex')
    const hermes = AGENT_DEFINITIONS.find((a) => a.id === 'hermes-agent')
    const ona = AGENT_DEFINITIONS.find((a) => a.id === 'ona')
    const openclaw = AGENT_DEFINITIONS.find((a) => a.id === 'openclaw')

    // Assert
    expect(claudeCode?.installDir).toBe('.claude')
    expect(continueAgent?.installDir).toBe('.continue')
    expect(cortex?.installDir).toBe('.snowflake/cortex')
    expect(hermes?.installDir).toBe('.hermes')
    expect(ona?.installDir).toBe('.ona')
    expect(openclaw?.installDir).toBe('.openclaw')
  })

  test('keeps scanning the former folder of agents whose installs moved to the universal source in CLI 1.12.1', () => {
    // Links and copies made by older installs still sit in these folders. If a
    // scanDir followed installDir, the app would stop showing them.
    // Arrange / Act
    const amp = AGENT_DEFINITIONS.find((a) => a.id === 'amp')
    const cursor = AGENT_DEFINITIONS.find((a) => a.id === 'cursor')
    const deepAgents = AGENT_DEFINITIONS.find((a) => a.id === 'deepagents')
    const droid = AGENT_DEFINITIONS.find((a) => a.id === 'droid')
    const goose = AGENT_DEFINITIONS.find((a) => a.id === 'goose')
    const kilo = AGENT_DEFINITIONS.find((a) => a.id === 'kilo')
    const opencode = AGENT_DEFINITIONS.find((a) => a.id === 'opencode')

    // Assert
    expect(amp?.installDir).toBe('.agents')
    expect(amp?.scanDir).toBe('.config/agents')
    expect(cursor?.installDir).toBe('.agents')
    expect(cursor?.scanDir).toBe('.cursor')
    expect(deepAgents?.installDir).toBe('.agents')
    expect(deepAgents?.scanDir).toBe('.deepagents/agent')
    expect(droid?.installDir).toBe('.agents')
    expect(droid?.scanDir).toBe('.factory')
    expect(goose?.installDir).toBe('.agents')
    expect(goose?.scanDir).toBe('.config/goose')
    expect(kilo?.installDir).toBe('.agents')
    expect(kilo?.scanDir).toBe('.kilo')
    expect(opencode?.installDir).toBe('.agents')
    expect(opencode?.scanDir).toBe('.config/opencode')
  })

  test('drops iFlow CLI and Replit, which the skills CLI no longer installs globally', () => {
    // Arrange / Act
    const cliIds: string[] = AGENT_DEFINITIONS.map((a) => a.cliId)
    // Assert
    expect(cliIds).not.toContain('iflow-cli')
    expect(cliIds).not.toContain('replit')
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

  test('links Antigravity into ~/.gemini/config/skills while Antigravity CLI installs to the universal source and still scans that folder', () => {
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
    expect(antigravityCli?.installDir).toBe('.agents')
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
    // Assert — installs to the universal source since CLI 1.12.1, scans ~/.zcode/skills
    expect(zcode?.cliId).toBe('zcode')
    expect(zcode?.installDir).toBe('.agents')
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
        installDir: '.agents',
        scanDir: '.grok',
      },
      {
        id: 'kimchi',
        cliId: 'kimchi',
        name: 'Kimchi',
        installDir: '.agents',
        scanDir: '.config/kimchi/harness',
      },
      {
        id: 'minimax-code',
        cliId: 'minimax-code',
        name: 'MiniMax Code',
        installDir: '.agents',
        scanDir: '.minimax',
      },
      {
        id: 'posit-assistant',
        cliId: 'posit-assistant',
        name: 'Posit Assistant',
        installDir: '.agents',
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

  test('treats every agent that installs to ~/.agents/skills as Universal so Install Skill never offers a checkbox that links nothing', () => {
    // Arrange
    const universalIds: readonly string[] = UNIVERSAL_AGENT_IDS
    // Act
    const missingFromUniversal = AGENT_DEFINITIONS.filter(
      (agent) =>
        agent.installDir === '.agents' && !universalIds.includes(agent.id),
    ).map((agent) => agent.id)
    // Assert
    expect(missingFromUniversal).toEqual([])
  })

  test('counts ForgeCode and Jazz as Universal although their project folders are their own', () => {
    // The CLI's readsCanonicalGlobally() also accepts agents whose
    // globalSkillsDir is ~/.agents/skills while skillsDir stays agent-specific.
    // Arrange / Act / Assert
    expect(UNIVERSAL_AGENT_IDS).toContain('forgecode')
    expect(UNIVERSAL_AGENT_IDS).toContain('jazz')
  })

  test('keeps agents that read only their own global folder out of Universal so they still get a symlink', () => {
    // Arrange / Act / Assert
    expect(UNIVERSAL_AGENT_IDS).toHaveLength(50)
    expect(UNIVERSAL_AGENT_IDS).not.toContain('claude-code')
    // These four use .agents/skills in projects but set globalReadsCanonical: false.
    expect(UNIVERSAL_AGENT_IDS).not.toContain('cortex')
    expect(UNIVERSAL_AGENT_IDS).not.toContain('hermes-agent')
    expect(UNIVERSAL_AGENT_IDS).not.toContain('ona')
    expect(UNIVERSAL_AGENT_IDS).not.toContain('openclaw')
    // Antigravity reads only ~/.gemini/config/skills; Antigravity CLI also reads the universal source.
    expect(UNIVERSAL_AGENT_IDS).not.toContain('antigravity')
    expect(UNIVERSAL_AGENT_IDS).toContain('antigravity-cli')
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
