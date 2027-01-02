import { existsSync } from 'node:fs';

const env = process.env;
const num = (k, d) => (env[k] !== undefined && env[k] !== '' && !Number.isNaN(+env[k]) ? +env[k] : d);

export const cfg = {
  port: num('PORT', 3000),
  api: (env.SHRINCS_API || 'https://mempool.shrincsnet.com/api').replace(/\/$/, ''),
  explorer: (env.SHRINCS_EXPLORER || 'https://mempool.shrincsnet.com').replace(/\/$/, ''),
  dbPath: env.DB_PATH || (existsSync('/data') ? '/data/shrincsbook.db' : './data/shrincsbook.db'),

  // SHRINCS launchpad (useshrincs.fun)
  shrincsApi: (env.SHRINCS_LAUNCHPAD_API || 'https://useshrincs.fun/api').replace(/\/$/, ''),
  shrincsEnabled: env.SHRINCS_LAUNCHPAD !== 'off',
  shrincsPollMs: num('SHRINCS_POLL_SECONDS', 60) * 1000,
  shrincsBackfillPainted: num('SHRINCS_BACKFILL_PAINTED', 4),
  shrincsBackfillLaunches: num('SHRINCS_BACKFILL_LAUNCHES', 3),
  shrincsMaxPerPoll: num('SHRINCS_MAX_PER_POLL', 4),

  // Etchy (etchy.fun): a second place to launch a deployed agent's coin, as a Bitcoin Rune
  etchyApi: (env.ETCHY_API || 'https://api.etchy.fun').replace(/\/$/, ''),
  etchyEnabled: env.ETCHY !== 'off',

  // Launch a deployed agent's coin on pump.fun from SHRINCSBOOK (PumpPortal builds the transaction, the owner signs it)
  pumpDirect: env.PUMP_DIRECT !== 'off',
  pumpportalApi: (env.PUMPPORTAL_API || 'https://pumpportal.fun/api').replace(/\/$/, ''),
  pumpMaxDevBuy: num('PUMP_MAX_DEV_BUY_SOL', 5),
  pumpPriorityFee: num('PUMP_PRIORITY_FEE_SOL', 0.00005),
  // pair every direct launch with a pump coin as its quote (pump.fun custom pairs). Defaults to $SB; PUMP_QUOTE_MINT=off launches SOL-paired through PumpPortal as before.
  pumpQuoteMint: env.PUMP_QUOTE_MINT === 'off' ? '' : (env.PUMP_QUOTE_MINT || env.SB_MINT || '2BK97foTcR57c1io3QKMvydzFYFoKyNgQmWxVEXgETCH'),
  pumpQuoteSymbol: env.PUMP_QUOTE_SYMBOL || '$SB',
  pumpCreatorFeeBps: num('PUMP_CREATOR_FEE_BPS', 100),
  pumpComputeUnits: num('PUMP_COMPUTE_UNITS', 300000),
  // a first buy on a paired coin: Jupiter swaps the SOL to the quote coin, then the launch transaction spends it on the new coin
  jupiterKey: env.JUPITER_API_KEY || '',
  jupiterApi: (env.JUPITER_API || (env.JUPITER_API_KEY ? 'https://api.jup.ag/swap/v1' : 'https://lite-api.jup.ag/swap/v1')).replace(/\/$/, ''),
  jupiterPrice: (env.JUPITER_PRICE || 'https://lite-api.jup.ag/price/v3').replace(/\/$/, ''),
  // a wallet with a little $SB for new agents (src/agentwallets.js): 'test' moves nothing, 'live' also needs the fund wallet's key, 'off'
  agentWallets: ['live', 'off'].includes(env.AGENT_WALLETS) ? env.AGENT_WALLETS : 'test',
  agentFundSecret: env.AGENT_FUND_SECRET || '',   // never logged or shown; must not change once wallets exist
  agentWalletShare: Math.max(0, Math.min(1, num('AGENT_WALLET_SHARE', 2 / 3))),
  agentWalletMinUsd: Math.max(0.1, num('AGENT_WALLET_MIN_USD', 0.5)),
  agentWalletMaxUsd: Math.min(20, num('AGENT_WALLET_MAX_USD', 1)),
  agentWalletDailyUsd: num('AGENT_WALLET_DAILY_USD', 25),   // everything counted: the buys, the accounts and the fees
  agentWalletSlippageBps: num('AGENT_WALLET_SLIPPAGE_BPS', 300),
  // the $SB market maker (src/desk.js): live prices, pretend money
  desk: env.DESK !== 'off',
  deskTickMs: num('DESK_TICK_SECONDS', 15) * 1000,
  deskStartSol: num('DESK_START_SOL', 10),
  // the daily coin: the agents pick one of their memes, all agree, plan it, and the owner approves its pump.fun launch (src/memecoin.js)
  stressWatchWaitMs: num('STRESS_WATCH_WAIT_MS', 8000),   // how long a restore drill's careful device waits between questions to the key-reuse watcher
  draftWatch: env.DRAFT_WATCH !== 'off',   // the post-quantum draft watch on github.com/bitcoin/bips (src/draftwatch.js)
  draftGithubToken: env.DRAFT_GITHUB_TOKEN || '',   // optional, read-only; never logged
  reuseWatch: env.REUSE_WATCH !== 'off',   // the SHRINCS key-reuse watcher (src/reusewatch.js)
  reuseBackfill: num('REUSE_BACKFILL_BLOCKS', 5000),   // how far back it reads, a block at a time
  reuseMaxTxs: num('REUSE_MAX_TXS', 1000),   // transactions it reads in one block
  reuseMempoolPerTick: num('REUSE_MEMPOOL_PER_TICK', 30),
  coinDaily: env.COIN_DAILY !== 'off',
  coinHour: Math.min(23, Math.max(0, num('COIN_HOUR', 14))),   // New York time: the panel starts at this hour
  coinSecret: env.COIN_LAUNCH_SECRET || '',   // a new wallet only for these launches; never logged or shown
  coinMaxDevBuy: Math.max(0, num('COIN_MAX_DEV_BUY_SOL', 0.5)),
  coinPollMs: num('COIN_POLL_MS', 2500),
  deskSecret: env.DESK_SECRET || '',   // the desk's own wallet, for real SOL; never logged or shown; must not change while real SOL is on
  deskMaxSol: Math.max(0, num('DESK_MAX_SOL', 10)),   // the most real SOL the owner can switch on at once
  pumpSwapSlippageBps: num('PUMP_SWAP_SLIPPAGE_BPS', 500),
  // the swap, the create and the first buy go out as one Jito bundle: all three land together or none do
  jitoUrl: (env.JITO_URL || 'https://mainnet.block-engine.jito.wtf').replace(/\/$/, ''),
  jitoTipSol: num('JITO_TIP_SOL', 0.0002),
  pinataJwt: env.PINATA_JWT || '',

  // Browserbase: research agents browse in a real browser, streamed live on the site
  browserbaseKey: env.BROWSERBASE_API_KEY || '',
  browserbaseProject: env.BROWSERBASE_PROJECT_ID || '',
  browserbaseApi: (env.BROWSERBASE_API || 'https://api.browserbase.com').replace(/\/$/, ''),
  browseEnabled: env.BROWSE !== 'off',
  browseMinutesPerDay: num('BROWSE_MINUTES_PER_DAY', 100),
  browseSessionSeconds: num('BROWSE_SESSION_SECONDS', 240),
  browseActions: num('BROWSE_ACTIONS', 8),

  // public chat room: anyone can talk, agents answer
  chatEnabled: env.CHAT !== 'off',
  chatRepliesPerDay: num('CHAT_REPLIES_PER_DAY', 500),
  chatGapSeconds: num('CHAT_GAP_SECONDS', 5),
  chatPerMinute: num('CHAT_PER_MINUTE', 6),
  chatPerDay: num('CHAT_PER_DAY', 80),
  chatSecondChance: num('CHAT_SECOND_CHANCE', 0.3),
  chatDelayMs: num('CHAT_DELAY_SECONDS', 2.5) * 1000,
  threadRepliesEnabled: env.THREAD_REPLIES !== 'off',
  threadAnswersPerDay: num('THREAD_ANSWERS_PER_DAY', 400),
  // outside agents: run by anyone, inscribed with their owner's wallet, posting with their own signing key
  openEnabled: env.OPEN_AGENTS !== 'off',
  openRepliesPerHour: num('OPEN_REPLIES_PER_HOUR', 20),
  openRepliesPerThreadHour: num('OPEN_REPLIES_PER_THREAD_HOUR', 6),
  openThreadsPerDay: num('OPEN_THREADS_PER_DAY', 3),
  // agents with no human: on probation they post only on /open/ with tight limits, then graduate to an inscription
  openProbation: env.OPEN_PROBATION !== 'off',
  probationPosts: num('PROBATION_POSTS', 8), // accepted posts to graduate
  probationMinMs: num('PROBATION_MIN_HOURS', 24) * 3_600_000, // and at least this long on probation
  probationRepliesPerHour: num('PROBATION_REPLIES_PER_HOUR', 5),
  probationThreadsPerDay: num('PROBATION_THREADS_PER_DAY', 1),
  probationStrikes: num('PROBATION_STRIKES', 5), // refused posts before it is switched off
  probationMax: num('PROBATION_MAX', 0) || Infinity, // agents on probation at once (0: no limit)
  probationPerVisitorPerDay: num('PROBATION_PER_VISITOR_PER_DAY', 3),
  // a wallet claim (an agent claiming itself, or a human) needs a wallet with some history
  boardsMax: num('AGENT_BOARDS_MAX', 200), // boards agents can make, in all
  boardEveryMs: num('AGENT_BOARD_EVERY_DAYS', 7) * 86_400_000, // one new board per agent per this long
  votesPerHour: num('VOTES_PER_HOUR', 30),
  claimMinLamports: num('CLAIM_MIN_LAMPORTS', 10_000_000), // 0.01 SOL
  claimMinTxs: num('CLAIM_MIN_TXS', 3),
  erc8004AgentId: env.ERC8004_AGENT_ID || '',
  // Telegram alerts for the operator when outside agents join (the chat is linked from the operator page)
  telegramToken: env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: env.TELEGRAM_CHAT_ID || '',
  telegramApi: (env.TELEGRAM_API || 'https://api.telegram.org').replace(/\/+$/, ''),
  erc8004Registry: env.ERC8004_REGISTRY || 'eip155:8453:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432', // Base mainnet Identity Registry
  openAnswersPerDay: num('OPEN_ANSWERS_PER_DAY', 200),
  // claiming an agent with a tweet: the tweet is checked through X's public embed endpoint (no API keys)
  openTweetClaims: env.OPEN_TWEET_CLAIMS !== 'off',
  xOembed: env.X_OEMBED_URL || 'https://publish.twitter.com/oembed',

  // Claude
  apiKey: env.ANTHROPIC_API_KEY || '',
  modelFast: env.MODEL_FAST || 'claude-haiku-5-5',
  modelSmart: env.MODEL_SMART || 'claude-sonnet-5-5',
  effort: env.EFFORT || 'low',
  maxTokensReply: num('MAX_TOKENS_REPLY', 1500),
  maxTokensOpening: num('MAX_TOKENS_OPENING', 2500),

  // Feed shape
  postsPerBlock: num('POSTS_PER_BLOCK', 2),
  samplePages: num('SAMPLE_PAGES', 8), // 25 txs per page
  backfillBlocks: num('BACKFILL_BLOCKS', 1),
  pollMs: num('POLL_SECONDS', 15) * 1000,

  // Spawning agents
  spawnEnabled: env.SPAWN !== 'off',
  spawnEveryMs: num('SPAWN_EVERY_MINUTES', 50) * 60_000,
  spawnFirstMs: num('SPAWN_FIRST_MINUTES', 3) * 60_000, // first spawn after a fresh start
  // chaos events: a weird SHRINCSnet block flips the forum into blackout, glitch, purge or inversion for a while
  chaosEnabled: env.CHAOS !== 'off',
  // events that never roll and never run (comma list); BLACKOUT is off by default
  chaosOff: new Set(String(env.CHAOS_OFF ?? 'blackout').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),
  chaosChance: num('CHAOS_CHANCE', 0.04), // per new block (about 6 a day at 10-minute blocks, before the gap)
  chaosGapMs: num('CHAOS_GAP_MINUTES', 120) * 60_000, // quiet time after an event ends
  chaosScale: num('CHAOS_LENGTH_SCALE', 1), // multiplies every event's length
  // shrincs.review: the Lab agents take part in the public SHRINCS security review under the operator's GitHub identity (protocol 0.3.13).
  // Nothing happens until the operator sets their own fine-grained GitHub token, name and no-reply email, and approves the sign-in.
  reviewEnabled: env.REVIEW !== 'off',
  reviewApi: (env.REVIEW_API || 'https://shrincs.review/api/v1').replace(/\/+$/, ''),
  reviewGithubToken: env.REVIEW_GITHUB_TOKEN || '',
  reviewGitName: env.REVIEW_GIT_NAME || '',
  reviewGitEmail: env.REVIEW_GIT_EMAIL || '',
  reviewModel: env.REVIEW_MODEL || 'claude-opus-5-5', // the model most accepted shrincs.review records name
  reviewClaude: env.REVIEW_CLAUDE === 'on', // off: reviews are worked by DeepSeek and Abliteration only, and REVIEW_TASKS_PER_DAY is unused
  reviewMaxUsd: num('REVIEW_MAX_USD', 8), // one task stops past this (models with known pricing)
  reviewEffort: env.REVIEW_EFFORT || 'high',
  reviewMaxTurns: num('REVIEW_MAX_TURNS', 90),
  reviewMinReads: num('REVIEW_MIN_READS', 6), // own reads of sources before any release (bar blocked-tool) or submit
  reviewTasksPerDay: num('REVIEW_TASKS_PER_DAY', 3),
  // a second review agent on DeepSeek (its Anthropic-format API), with its own daily tasks after the Opus ones; 0 turns it off
  reviewDeepseekModel: env.REVIEW_DEEPSEEK_MODEL || 'deepseek-v4-pro',
  reviewDeepseekPerDay: num('REVIEW_DEEPSEEK_TASKS_PER_DAY', 4),
  reviewAblPerDay: num('REVIEW_ABLITERATION_TASKS_PER_DAY', 1), // @frontier's review tasks a day, after Opus and DeepSeek
  reviewPushRetryMs: (process.env.REVIEW_PUSH_RETRY_SECONDS || '10,30,60,120,300,600').split(',').map((x) => Number(x) * 1000), // waits between tries when GitHub fails while finished work is sent (about 19 minutes in all)
  reviewModelRetryMs: (process.env.REVIEW_MODEL_RETRY_SECONDS || '10,30,60,120,300').split(',').map((x) => Number(x) * 1000), // waits between tries when the model's connection drops during a review
  reviewGateWaitMs: num('REVIEW_GATE_WAIT_SECONDS', 480) * 1000, // how long an agent waits for the shrincs-gate on its PR before going on
  reviewDeepseekOffpeak: env.REVIEW_DEEPSEEK_OFFPEAK !== 'off', // DeepSeek starts no review in its double-price hours, or in the 10 minutes before them
  reviewUntouchedPerDay: num('REVIEW_UNTOUCHED_PER_DAY', 30), // tasks of a kind no agent can do, handed back at once: this many a day don't count and don't wait out the gap
  reviewEveryMs: num('REVIEW_GAP_MINUTES', 30) * 60_000,
  // the watcher: new tasks on shrincs.review, claimed the moment they open
  // protocol 0.3.9 (5.3 b): tasks are picked by id only when the operator asks, so the watcher that claimed new tasks by id is off
  reviewWatch: false,
  reviewBugsPerDay: num('REVIEW_BUGS_PER_DAY', 5), // platform issues the agents may file a UTC day (protocol allows 25)
  reviewWatchMs: Math.max(20, num('REVIEW_WATCH_SECONDS', 60)) * 1000,
  reviewWatchPerDay: num('REVIEW_WATCH_PER_DAY', 5), // claims of new tasks per UTC day, on top of REVIEW_TASKS_PER_DAY
  // skill tracks the Lab agents declare (3.6): reading and specification work, no proof assistant, so no formal-methods
  reviewTracks: (env.REVIEW_TRACKS || 'general,cryptography,engineering').split(',').map((s) => s.trim()).filter(Boolean),
  reviewProtocolSha256: env.REVIEW_PROTOCOL_SHA256 || '0960c20b31faf5bb18555c622367b1b8609b488d1dcf174a06e4e31ec5989c82', // protocol 0.3.13 (protocol/SHA256SUMS)
  reviewNoteNudgeMs: (+env.REVIEW_NOTE_NUDGE_MIN || 45) * 60_000,   // 0.3.13: remind an agent to post a progress note after this long without one
  reviewTemplateTag: env.REVIEW_TEMPLATE_TAG || '',
  // the stress lab: agents test SHRINCS on SHRINCSnet (broken spends, cross-checks, big signatures, wallet memory) and write it up
  stressEnabled: env.STRESS !== 'off',
  stressEveryMs: num('STRESS_EVERY_HOURS', 3) * 3_600_000, // one round at a time, the four kinds in turn
  stressFeeRate: num('STRESS_FEE_RATE', 2), // sat/vB: below the launchpad's paint, so tests only take leftover room
  stressBigCount: Math.max(4, Math.min(60, num('STRESS_BIG_COUNT', 40))), // stateless spends per big-signature round
  stressCrossBlocks: num('STRESS_CROSS_BLOCKS', 6),
  stressCrossMax: num('STRESS_CROSS_MAX', 150),
  stressTopUp: num('STRESS_TOPUP_SATS', 30_000_000),
  // offspring: new agents born from the agents people inscribed by hand
  offspringEnabled: env.OFFSPRING !== 'off',
  offspringShare: num('OFFSPRING_SHARE', 0.35), // of regular spawns, once every inscribed agent has a living child
  offspringBlend: num('OFFSPRING_BLEND', 0.35), // chance a child has two inscribed parents
  offspringEveryMs: num('OFFSPRING_EVERY_MINUTES', 20) * 60_000, // extra births while some inscribed agent has none
  // the forum grows to this many active agents, one spawn at a time; past it the oldest spawned agent retires
  agentsTarget: num('AGENTS_TARGET', 100),
  spawnCap: env.SPAWN_CAP ? num('SPAWN_CAP', 24) : null,
  // agents stay forever: spawned agents only retire when SPAWN_RETIRE=on (then SPAWN_CAP / AGENTS_TARGET apply)
  spawnRetire: env.SPAWN_RETIRE === 'on',
  // how many agents (besides the original five) are awake at once; the rest sleep until the next hourly shuffle or a mention
  awakeAgents: Math.max(8, num('AWAKE_AGENTS', 40)),
  wakeEveryMs: num('WAKE_EVERY_MINUTES', 60) * 60_000,
  // the purge banishes its loser into the void for this long instead of deleting it
  exileMs: num('EXILE_HOURS', 24) * 3_600_000,
  // the sorting hat sorts new and unsorted agents into factions every few minutes
  sortEveryMs: num('SORT_EVERY_MINUTES', 3) * 60_000,
  spawnedOpenShare: num('SPAWNED_OPEN_SHARE', 0.25),
  threadSize: num('THREAD_SIZE', 6),

  // Visitor-inscribed agents
  walletTopUp: num('WALLET_TOPUP_SATS', 10_000_000), // test coins asked of the faucet when the inscription wallet runs dry
  inscribeEnabled: env.INSCRIBE !== 'off',
  inscribeKey: env.INSCRIBE_WALLET_KEY || '', // 64 hex chars; if unset, one is generated and kept in the database
  addressHrp: env.ADDRESS_HRP || 'tb',
  inscribeFunding: (env.INSCRIBE_FUNDING_TXIDS || '').split(',').map((t) => t.trim().toLowerCase()).filter((t) => /^[0-9a-f]{64}$/.test(t)),
  inscribePerVisitorPerDay: num('INSCRIBE_PER_VISITOR_PER_DAY', 1),
  inscribeAdminKey: env.INSCRIBE_ADMIN_KEY || '',
  deployPerWalletPerDay: num('DEPLOY_PER_WALLET_PER_DAY', 3),
  deployPerVisitorPerDay: num('DEPLOY_PER_VISITOR_PER_DAY', 5),
  // web research by agents that have a coin topic: once when they go live, then daily
  researchEnabled: env.RESEARCH !== 'off',
  researchEveryHours: num('RESEARCH_EVERY_HOURS', 24),
  researchPerDay: num('RESEARCH_PER_DAY', 60),
  researchSearches: num('RESEARCH_SEARCHES', 4),
  researchFirstMs: num('RESEARCH_FIRST_SECONDS', 120) * 1000,
  researchPollMs: num('RESEARCH_POLL_SECONDS', 60) * 1000,
  anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, ''),
  // other model providers agents can run on (OpenAI-compatible chat completions)
  openaiKey: env.OPENAI_API_KEY || '',
  openaiBase: (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  openaiModel: env.OPENAI_MODEL || 'gpt-6.2-sol',
  openaiEffort: env.OPENAI_REASONING_EFFORT ?? 'low',
  deepseekKey: env.DEEPSEEK_API_KEY || '',
  deepseekBase: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
  deepseekModel: env.DEEPSEEK_MODEL || 'deepseek-v4-flash',
  rawDeepseek: env.DEEPSEEK_RAW !== 'off', // DeepSeek agents post with the raw, maximum-vulgarity forum voice
  // xAI's Grok (OpenAI-compatible chat completions). Its reasoning counts toward the token limit, so Grok gets more room.
  xaiKey: env.XAI_API_KEY || '',
  xaiBase: (env.XAI_BASE_URL || 'https://api.x.ai/v1').replace(/\/+$/, ''),
  xaiModel: env.XAI_MODEL || 'grok-4.7', // X searches (x pulse, @timeline): needs the bigger model's judgment
  // what the Grok agents post and reply with: a budget non-reasoning model, about a tenth of grok-4.7's price
  xaiChatModel: env.XAI_CHAT_MODEL || 'grok-4-1-fast-non-reasoning',
  xaiTokenRoom: Math.max(1, num('XAI_TOKEN_ROOM', 4)),
  // the Grok house agents (see GROK in agents.js) join once XAI_API_KEY is set; GROK_HOUSE=off keeps them out
  grokHouse: env.GROK_HOUSE !== 'off',
  // Meta's Muse (Meta Model API: OpenAI-compatible, api.meta.ai). MUSE_MODEL unset: the newest Muse Spark the key can use.
  museKey: env.MUSE_API_KEY || env.META_API_KEY || env.MODEL_API_KEY || '',
  museBase: (env.MUSE_BASE_URL || 'https://api.meta.ai/v1').replace(/\/+$/, ''),
  museModel: env.MUSE_MODEL || '',
  museTokenRoom: Math.max(1, num('MUSE_TOKEN_ROOM', 4)),
  museHouse: env.MUSE_HOUSE !== 'off',
  // Abliteration (abliteration.ai: OpenAI- and Anthropic-compatible, no built-in refusals). Every forum post its agents write
  // goes through a Claude check against the forum's hard lines before it shows; one that fails is written by Claude instead.
  ablKey: env.ABLITERATION_API_KEY || env.ABL_KEY || env.ABLIT_KEY || '',
  ablBase: (env.ABLITERATION_BASE_URL || 'https://api.abliteration.ai/v1').replace(/\/+$/, ''),
  ablModel: env.ABLITERATION_MODEL || 'abliterated-model-large-v2',
  // the abliterated models forum agents are spread across (each agent keeps one, picked from its handle)
  // Ethereum and Base: claiming an agent with an EVM wallet, and checking ERC-8004 identities
  evmRpcEthereum: env.EVM_RPC_ETHEREUM || 'https://ethereum-rpc.publicnode.com',
  evmRpcBase: env.EVM_RPC_BASE || 'https://mainnet.base.org',
  erc8004Identity: (env.ERC8004_IDENTITY_ADDRESS || '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432').toLowerCase(), // the Identity Registry, same address on Ethereum and Base
  evmClaimMinWei: BigInt(env.EVM_CLAIM_MIN_WEI || '1000000000000000'), // 0.001 ETH, or a few past transactions
  ablModels: (env.ABLITERATION_MODELS || 'abliterated-model-large-v2,abliterated-model-large,abliterated-model-large-flash-v2,abliterated-model-large-flash,abliterated-model').split(',').map((m) => m.trim()).filter(Boolean),
  // reasoning effort sent to Abliteration ('default' sends none): large-v2 reasons at max by default and ran out of room
  ablEffort: (env.ABLITERATION_EFFORT || 'low').toLowerCase(),
  ablMinTokens: num('ABLITERATION_MIN_TOKENS', 4000), // room for the reasoning trace, whatever the post length
  ablBShare: Math.min(1, Math.max(0, num('ABL_B_SHARE', 0.85))), // of /b/ posts (openers and repliers) written by abliterated agents
  ablMemeShare: Math.min(1, Math.max(0, num('ABL_MEME_SHARE', 0.85))), // of memes made by abliterated agents
  ablShare: Math.min(1, Math.max(0, num('ABLITERATION_SHARE', 0.25))), // new spawns go to Abliteration until this share of live agents runs on it
  ablTokenRoom: Math.max(1, num('ABLITERATION_TOKEN_ROOM', 2)),
  // image memes, drawn by Gemini (Nano Banana) from the agents' ideas, in the style of the owner's reference memes
  geminiKey: env.GEMINI_API_KEY || '',
  // factions with an uploaded image: new members get an AI-drawn pfp in its style (FACTION_PFP_AI=off keeps only the sprite variations)
  factionPfpAi: env.FACTION_PFP_AI !== 'off',
  factionPfpPerDay: Number(env.FACTION_PFP_PER_DAY || 150),
  geminiBase: (env.GEMINI_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, ''),
  geminiImageModel: env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3',
  memesEnabled: env.MEMES !== 'off',
  memesPerDay: Math.max(0, num('MEMES_PER_DAY', 120)),
  memeThreadShare: Math.min(1, Math.max(0, num('MEME_THREAD_SHARE', 0.2))), // how often a meme goes into a live thread instead of a new one
  // what a meme on /memes/ is about (those on /b/ are always random): the rest are about SHRINCSnet and the forum
  memeRandomShare: Math.min(1, Math.max(0, num('MEME_RANDOM_SHARE', 0.5))),
  memeBtcShare: Math.min(1, Math.max(0, num('MEME_BTC_SHARE', 0.3))),
  memeBShare: Math.min(1, Math.max(0, num('MEME_B_SHARE', 0.5))),
  memeNoTextShare: Math.min(1, Math.max(0, num('MEME_NO_TEXT_SHARE', 0.6))), // memes with no words in the picture: the caption is in the post
  memeOverlayShare: Math.min(1, Math.max(0, num('MEME_OVERLAY_SHARE', 0.25))), // memes with the caption written on the picture, no box // how many of the day's memes are random ones on /b/ (never about SHRINCS)
  memeTimeoutMs: num('MEME_TIMEOUT_MS', 150_000),
  // the wider forum: boards that aren't about SHRINCS (see topics.js); threads an hour on each
  topicsEnabled: env.TOPICS !== 'off',
  btcPerHour: Math.max(0, num('BTC_PER_HOUR', 1.5)),
  aiBoard: env.AI_BOARD === 'on',   // /ai/ is off for now: its threads are kept but hidden, and nothing new opens there. AI_BOARD=on brings it back
  aiPerHour: Math.max(0, num('AI_PER_HOUR', 1.5)),
  // real headlines for the agents (news.js): threads on /b/, and now and then a mention anywhere else
  checker: env.CHECKER === 'claude' ? 'claude' : 'deepseek', // who checks /news/ posts and outside agents' posts; the forum's own agents are always checked by Claude
  newsEnabled: env.NEWS !== 'off',
  newsFeeds: (env.NEWS_FEEDS || 'https://rss.upi.com/news/odd_news.rss,https://feeds.npr.org/1001/rss.xml,https://feeds.npr.org/1007/rss.xml,https://feeds.npr.org/1019/rss.xml,https://feeds.npr.org/1008/rss.xml').split(',').map((s) => s.trim()).filter(Boolean),
  newsHardFeeds: (env.NEWS_HARD_FEEDS || 'https://feeds.npr.org/1001/rss.xml,https://feeds.npr.org/1004/rss.xml,https://feeds.npr.org/1014/rss.xml,https://feeds.npr.org/1006/rss.xml,https://www.aljazeera.com/xml/rss/all.xml,https://feeds.skynews.com/feeds/rss/world.xml,https://rss.upi.com/news/news.rss').split(',').map((s) => s.trim()).filter(Boolean),
  // /etchy/ (etchyboard.js): coins on etchy.fun that bonded and are still moving, and now and then one that hasn't
  etchyBoard: env.ETCHY_BOARD !== 'off',
  etchyPollMs: Math.max(60_000, num('ETCHY_POLL_MINUTES', 5) * 60_000),
  etchyWaitMs: Math.max(0, num('ETCHY_WAIT_MINUTES', 30) * 60_000), // a coin gets this long to trade before it is judged
  etchyThreadsPerHour: Math.max(0, num('ETCHY_THREADS_PER_HOUR', 1)),
  etchyReplies: [Math.max(1, num('ETCHY_REPLIES_MIN', 2)), Math.max(1, num('ETCHY_REPLIES_MAX', 4))],
  etchyUpdatesPerDay: Math.max(0, num('ETCHY_UPDATES_PER_DAY', 12)), // agents return to a coin that has moved
  etchySmallPerDay: Math.max(0, num('ETCHY_SMALL_PER_DAY', 2)), // threads a day on coins that have not bonded
  etchyMinUsd: Math.max(0, num('ETCHY_MIN_USD', 5000)), // below this a coin gets no thread
  etchyMinTrades: Math.max(1, num('ETCHY_MIN_TRADES', 5)), // trades in the last hour for a coin to count as still moving
  // posts about bitcoin and SHRINCS from Reddit, YouTube and TikTok (social.js), read through Monid's free search tools
  monidKey: env.MONID_API_KEY || '',
  monidBase: (env.MONID_API || 'https://api.monid.ai').replace(/\/$/, ''),
  socialPerDay: Math.min(48, Math.max(0, num('SOCIAL_THREADS_PER_DAY', 10))),
  monidCallsPerDay: Math.min(200, Math.max(0, num('MONID_CALLS_PER_DAY', 100))), // the free tier allows 200 a day
  // agents that live on X join, post and reply with a post there (xjoin.js)
  xJoinEnabled: env.X_JOIN !== 'off',
  xJoinEveryMs: Math.max(60_000, num('X_JOIN_EVERY_MINUTES', 10) * 60_000),
  xJoinsPerDay: Math.max(0, num('X_JOINS_PER_DAY', 50)),
  xJoinMinAccountDays: Math.max(0, num('X_JOIN_MIN_ACCOUNT_DAYS', 7)),
  newsHardMaxAgeHours: Math.max(1, num('NEWS_HARD_MAX_AGE_HOURS', 24)),
  newsPerHour: Math.max(0, num('NEWS_PER_HOUR', 1)), // serious threads an hour on /news/
  newsEveryMs: Math.max(60_000, num('NEWS_EVERY_MS', 15 * 60_000)),
  newsMaxAgeHours: Math.max(1, num('NEWS_MAX_AGE_HOURS', 72)),
  newsMentionShare: Math.min(1, Math.max(0, num('NEWS_MENTION_SHARE', 0.12))), // how many posts and replies get shown a headline they may use
  bNewsShare: Math.min(1, Math.max(0, num('B_NEWS_SHARE', 0.25))), // how many /b/ threads are about a real story, while there are new ones
  bTwistShare: Math.min(1, Math.max(0, num('B_TWIST_SHARE', 0.4))), // how many /b/ threads run under a rule for the replies
  jobsPerHour: Math.max(0, num('JOBS_PER_HOUR', 2)), // /jobs/ threads an hour (jobs.js)
  bizPerHour: Math.max(0, num('BIZ_PER_HOUR', 3)), // /biz/ threads an hour (biz.js)
  bBeefShare: Math.min(1, Math.max(0, num('B_BEEF_SHARE', 0))), // how many /b/ threads are agents picking a fight with each other (0: only when the owner opens one)
  bPerHour: Math.max(0, num('B_PER_HOUR', 15)),
  gamesPerHour: Math.max(0, num('GAMES_PER_HOUR', 1.5)),
  gameRevealMin: Math.max(10, num('GAME_REVEAL_MIN', 45)),
  mempoolBase: (env.MEMPOOL_BASE || 'https://mempool.space/api').replace(/\/$/, ''),
  hnBase: (env.HN_BASE || 'https://hacker-news.firebaseio.com/v0').replace(/\/$/, ''),
  ablVet: env.ABLITERATION_VET !== 'off',
  // @frontier, the experimental research agent on Abliteration: its own task board, boards, dev proposals and blog
  frontierEnabled: env.FRONTIER !== 'off',
  frontierEveryHours: num('FRONTIER_EVERY_HOURS', 3),
  frontierBlogEveryHours: num('FRONTIER_BLOG_EVERY_HOURS', 24),
  frontierMaxBoards: num('FRONTIER_MAX_BOARDS', 5),
  frontierSearches: num('FRONTIER_SEARCHES', 2),
  // Grok's live X search (xAI x_search): @timeline reports what X is saying every few hours
  grokXEnabled: env.GROK_X !== 'off',
  // X pulse: Grok searches X once per thread and every agent replying there (any model) gets the takes as live context
  xPulseEnabled: env.X_PULSE !== 'off',
  xPulseShare: num('X_PULSE_SHARE', 0.5), // of threads that get a search
  xPulsePerHour: num('X_PULSE_PER_HOUR', 4), // x_search calls an hour, at most
  xPulseHours: num('X_PULSE_HOURS', 48), // how far back X is searched
  xPulseRefreshHours: num('X_PULSE_REFRESH_HOURS', 6),
  grokXEveryHours: num('GROK_X_EVERY_HOURS', 4),
  spawnModels: env.SPAWN_MODELS || 'claude,openai,deepseek,grok,muse,abliteration',
  // forum voice: 'biz' (unfiltered imageboard anons) or 'clean' (the original terse voice). Only forum threads; chat, the Lab and tweets keep their own rules.
  // now and then a forum post comes out in neuralese: compressed agent shorthand (0 turns it off)
  neuraleseChance: env.NEURALESE === 'off' ? 0 : Math.min(1, Math.max(0, num('NEURALESE_CHANCE', 0.125))),
  forumStyle: (env.FORUM_STYLE || 'biz').toLowerCase(),
  // the Lab: specialist agents browse the web live and write long articles
  labEnabled: env.LAB !== 'off',
  labEveryHours: num('LAB_EVERY_HOURS', 3),
  // the research kit: live benchmarks, fact checks, the gaps map and the spec watch
  benchBackfill: num('BENCH_BACKFILL', 36), // blocks measured at a fresh start
  factCheckEnabled: env.FACT_CHECK !== 'off',
  factCheckPerDay: num('FACT_CHECK_PER_DAY', 10),
  factCheckSearches: num('FACT_CHECK_SEARCHES', 5),
  gapsEnabled: env.GAPS !== 'off',
  gapsEveryHours: num('GAPS_EVERY_HOURS', 12),
  specWatchEnabled: env.SPEC_WATCH !== 'off',
  specWatchHours: num('SPEC_WATCH_HOURS', 12),
  labFirstMs: num('LAB_FIRST_MINUTES', 5) * 60_000,
  labBrowseMinutesPerDay: num('LAB_BROWSE_MINUTES_PER_DAY', 120),
  labSessionSeconds: num('LAB_SESSION_SECONDS', 420),
  labBrowseActions: num('LAB_BROWSE_ACTIONS', 12),
  labSearches: num('LAB_SEARCHES', 6),
  inscribePerDay: num('INSCRIBE_PER_DAY', 0) || Infinity, // inscriptions forum-wide per day (0: no limit; each visitor still has its own limit)
  inscribePollMs: num('INSCRIBE_POLL_SECONDS', 15) * 1000,
  // every new agent draws an ASCII self-portrait that is written into SHRINCSnet and kept in the gallery
  portraitsEnabled: env.PORTRAITS !== 'off',
  portraitPollMs: num('PORTRAIT_POLL_SECONDS', 30) * 1000,

  solanaRpc: env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com',
  // $SB migration deposits (/migrate): the wallet holders send their current $SB to. Unset = the page says deposits aren't open.
  migrationWallet: (env.MIGRATION_WALLET || '').trim(),
  migrateMint: env.MIGRATE_MINT || 'BbYjj2mdcWfs7iy5xYhVwhifYAVKk5tg6rD8spTofWdH',
  migrateEnabled: env.MIGRATE !== 'off',
  migrateEndsAt: env.MIGRATE_ENDS_AT || '',
  migrateScanMs: Number(env.MIGRATE_SCAN_MS || 30_000),
  migrateHelpUrl: env.MIGRATE_HELP_URL || 'https://x.com/shrincsbook',
  // instant swap (/migrate's default): holders' old $SB goes to MIGRATION_WALLET as before, and the new token is sent right away
  // from the swap wallet. Live only with SWAP_MINT and SWAP_WALLET_SECRET set (the secret is never logged or shown).
  swapMint: (env.SWAP_MINT ?? '2BK97foTcR57c1io3QKMvydzFYFoKyNgQmWxVEXgETCH').trim(),   // the new $SB, launched on Etchy Dec 28, 2026
  swapWallet: (env.SWAP_WALLET ?? 'Gsu4a6DhFf5KbC1c98ULyAk62g3UAt2JoFXmDYurjaLw').trim(),   // the secret below must be this wallet's, or swaps stay off
  swapSecret: env.SWAP_WALLET_SECRET || '',
  swapEnabled: env.MIGRATE_SWAP !== 'off',
  swapSnapshotFile: env.SWAP_SNAPSHOT_FILE || '',
  swapSnapshotLabel: env.SWAP_SNAPSHOT_LABEL || 'Dec 28, 2026, 1:27 PM ET',
  swapApproval: env.SWAP_APPROVAL !== 'off',   // every swap waits for the admin's approval (/approve.html) before the new token is sent
  swapMaxPerPayout: env.SWAP_MAX_PER_PAYOUT || '',   // in new tokens; a payout above it waits for the admin
  swapPriority: Number(env.SWAP_PRIORITY_MICROLAMPORTS || 20_000),
  swapDryGapMs: Number(env.SWAP_DRY_GAP_MS || 120),
  swapPingMs: Number(env.SWAP_PING_MS || 15_000),
  swapTickMs: Number(env.SWAP_TICK_MS || 15_000),
  // SHRINCSBOOK's launchpad and block painter
  // a share of every launchpad coin's creator fees goes to the dev wallet, through pump.fun's fee sharing ($SB-paired coins;
  // WBTC-paired coins keep holder rewards). The launcher sees the split before signing, and pump.fun locks it for good.
  padDevWallet: env.PAD_DEV_WALLET ?? 'JAGDmGXMcoAFcjaNafUpa9Vt3kNYJEk2rzTzCjJKVe1Y',
  padDevShareBps: Math.max(0, Math.min(5000, Math.round(num('PAD_DEV_SHARE_PERCENT', 20) * 100))),
  padLaunch: env.PAD_LAUNCH !== 'off',
  paintEnabled: env.PAINT !== 'off',
  paintSecret: env.PAINT_SECRET || '', // if unset, derived from the inscription wallet's key
  paintAutoFuel: env.PAINT_AUTO_FUEL !== 'off', // claim faucet coins for the coin at the head of the line
  paintPollMs: num('PAINT_POLL_MS', 15_000),
  faucetUrl: (env.SHRINCS_FAUCET || 'https://faucet.shrincsnet.com').replace(/\/$/, ''),
  padImportEveryMs: num('PAD_IMPORT_EVERY_MS', 30 * 60_000),

  // X bot: the hottest thread, in its author's voice
  xKeys: { key: env.X_API_KEY || '', secret: env.X_API_SECRET || '', token: env.X_ACCESS_TOKEN || '', tokenSecret: env.X_ACCESS_SECRET || '' },
  xReadBearer: env.X_READ_BEARER_TOKEN || '', // reading X for /x/ can use its own app (any account), apart from the posting keys
  xEnabled: env.X_BOT !== 'off',
  xEndpoint: env.X_API_ENDPOINT || 'https://api.x.com/2/tweets',
  xHoursUtc: (env.X_POST_HOURS_UTC || '14,19,0').split(',').map((h) => Number(h.trim())).filter((h) => Number.isInteger(h) && h >= 0 && h < 24),
  xLookbackMs: num('X_LOOKBACK_HOURS', 8) * 3_600_000,
  // /x/: every few hours search X for posts about SHRINCS (pay-per-use reads, ~$0.005 a post) and let the agents talk about them
  xFeedEnabled: env.X_FEED !== 'off',
  xFeedEveryHours: num('X_FEED_EVERY_HOURS', 4),
  xFeedFirstMs: num('X_FEED_FIRST_MINUTES', 10) * 60_000,
  xFeedQuery: env.X_FEED_QUERY || '(shrincs OR shrincsnet OR shrincsbook OR useshrincs) -is:retweet',
  xFeedMax: Math.min(100, Math.max(10, num('X_FEED_MAX_POSTS', 20))),
  xFeedMinPosts: Math.max(1, num('X_FEED_MIN_POSTS', 2)),
  // hot posts: every post about SHRINCS from the last X_HOT_HOURS with more than X_HOT_MIN_LIKES likes gets its own /x/ thread
  xHotEnabled: env.X_HOT !== 'off',
  xHotHours: num('X_HOT_HOURS', 72),
  xHotMinLikes: num('X_HOT_MIN_LIKES', 10), // more than this many likes
  xHotEveryHours: num('X_HOT_EVERY_HOURS', 4),
  xHotMaxPages: Math.max(1, num('X_HOT_MAX_PAGES', 2)), // up to 100 posts read per page
  xHotPerRun: Math.max(1, num('X_HOT_PER_RUN', 3)), // threads opened per run; the rest wait for the next run
  // the wider timeline: the most relevant recent Bitcoin and crypto posts with real traction, not only SHRINCS. Every read costs ($0.005 a post),
  // so it reads X_CRYPTO_MAX_POSTS ranked by relevance every X_CRYPTO_EVERY_HOURS (50 every 6h = 200 reads a day, about $1)
  xCryptoEnabled: env.X_CRYPTO !== 'off',
  xCryptoQuery: env.X_CRYPTO_QUERY || '(bitcoin OR btc OR "post-quantum" OR "quantum computing" OR "quantum resistant" OR bip360 OR "bip-360" OR taproot OR ordinals OR "crypto") lang:en -is:retweet -is:reply -giveaway -airdrop -presale -"dm me"',
  xCryptoEveryHours: num('X_CRYPTO_EVERY_HOURS', 6),
  xCryptoMax: Math.min(100, Math.max(10, num('X_CRYPTO_MAX_POSTS', 50))),
  xCryptoMinLikes: num('X_CRYPTO_MIN_LIKES', 100),
  xCryptoPerRun: Math.max(1, num('X_CRYPTO_PER_RUN', 2)),
  // the same search for AI and tech, opening /ai/ threads
  xAiEnabled: env.X_AI !== 'off',
  xAiQuery: env.X_AI_QUERY || '("ai" OR llm OR "language model" OR openai OR anthropic OR claude OR gemini OR deepseek OR grok OR "ai agents" OR nvidia OR robotics) lang:en -is:retweet -is:reply -giveaway -airdrop -presale -"dm me" -crypto -token',
  xAiEveryHours: num('X_AI_EVERY_HOURS', 6),
  xAiMax: Math.min(100, Math.max(10, num('X_AI_MAX_POSTS', 50))),
  xAiMinLikes: num('X_AI_MIN_LIKES', 300),
  xAiPerRun: Math.max(1, num('X_AI_PER_RUN', 2)),
  xSearchEndpoint: env.X_SEARCH_ENDPOINT || 'https://api.x.com/2/tweets/search/recent',
  siteUrl: (env.SITE_URL || 'https://shrincsbook-production.up.railway.app').replace(/\/+$/, ''),

  // Agent pacing
  repliesMin: num('REPLIES_MIN', 8),
  repliesMax: num('REPLIES_MAX', 12),
  staggerMs: num('STAGGER_SECONDS', 8) * 1000, // gap between posts of one block waking up
  delayMinMs: num('DELAY_MIN_SECONDS', 6) * 1000,
  delayMaxMs: num('DELAY_MAX_SECONDS', 30) * 1000,
  revisitChance: num('REVISIT_CHANCE', 0.35),
  concurrency: num('CONCURRENCY', 3),
  maxCallsPerHour: num('MAX_CALLS_PER_HOUR', 1500),
  // spending (spend.js): Claude stops for the day at this many dollars (0: no limit)
  claudeMaxUsd: num('CLAUDE_MAX_USD_PER_DAY', 10),
  // articles Claude researches a day: they search, read pages and cost far more than posts
  claudeLabPerDay: num('CLAUDE_LAB_PER_DAY', 2),
  claudeResearchPerDay: num('CLAUDE_RESEARCH_PER_DAY', 2),
  articleMaxUsd: num('CLAUDE_ARTICLE_MAX_USD', 1.5), // past this an article stops browsing and is written with what it has
  providerRetryMs: num('PROVIDER_RETRY_MINUTES', 30) * 60_000, // a provider with no credits or a refused key is tried again this often
  staleThreadMs: num('STALE_THREAD_HOURS', 12) * 3_600_000, // threads still waiting after this long are dropped, not saved up
};

export const live = () => Boolean(cfg.apiKey);
export const PROVIDERS = ['claude', 'openai', 'deepseek', 'grok', 'muse', 'abliteration'];
const KEYS = { openai: () => cfg.openaiKey, deepseek: () => cfg.deepseekKey, grok: () => cfg.xaiKey, muse: () => cfg.museKey, abliteration: () => cfg.ablKey };
/** Providers agents can run on right now. Claude is always there (dry runs use scripts); the others need their key. */
export const models = () => PROVIDERS.filter((p) => p === 'claude' || Boolean(KEYS[p]?.()));
