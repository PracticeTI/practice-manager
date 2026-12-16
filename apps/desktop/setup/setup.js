/* First-run setup wizard renderer. Talks to the main process through `window.pmSetup`. */

const api = window.pmSetup

const state = {
  flow: null,
  connectionString: '',
  createDatabase: false,
  dataDir: '',
}

const $ = (id) => document.getElementById(id)

function show(viewId) {
  for (const view of document.querySelectorAll('.view')) {
    view.classList.toggle('hidden', view.id !== viewId)
  }
  const target = $(viewId)
  const firstInput = target?.querySelector('input')
  if (firstInput) firstInput.focus()
}

function setStatus(element, message, kind = '') {
  if (!element) return
  element.textContent = message || ''
  element.classList.toggle('error', kind === 'error')
  element.classList.toggle('ok', kind === 'ok')
}

function friendlyPath(value) {
  return String(value || '').replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
}

function redactConnection(value) {
  try {
    const url = new URL(value)
    if (url.password) url.password = '***'
    return url.toString()
  } catch {
    return 'Invalid connection string'
  }
}

function appendProgress(message) {
  const log = $('progress-log')
  const item = document.createElement('li')
  item.textContent = message
  log.appendChild(item)
  log.scrollIntoView({ block: 'end' })
}

function configureAdminView({ flow, title, lede, summaryLines, submitLabel }) {
  state.flow = flow
  $('admin-heading').textContent = title
  $('admin-lede').textContent = lede

  const summary = $('admin-summary')
  summary.textContent = ''
  for (const [label, value] of summaryLines) {
    const row = document.createElement('div')
    const strong = document.createElement('strong')
    strong.textContent = `${label}: `
    row.appendChild(strong)
    row.appendChild(document.createTextNode(value))
    summary.appendChild(row)
  }

  $('btn-admin-submit').textContent = submitLabel
  setStatus($('admin-status'), '')
  $('admin-password').value = ''
  $('admin-confirm').value = ''
  show('view-admin')
  $('admin-username').focus()
}

async function testConnection(inputId, statusId) {
  const input = $(inputId)
  const status = $(statusId)
  const connectionString = input.value.trim()

  if (!connectionString) {
    setStatus(status, 'Paste a connection string first.', 'error')
    return { ok: false }
  }

  setStatus(status, 'Testing connection…')
  const result = await api.testConnection({ connectionString })
  if (result.ok) {
    setStatus(status, `Connected to database "${result.database}".`, 'ok')
  } else {
    setStatus(status, result.error || 'Could not connect.', 'error')
  }
  return result
}

async function continueWithAdvanced(flow) {
  const isSupabase = flow === 'supabase'
  const input = $(isSupabase ? 'supabase-url' : 'external-url')
  const status = $(isSupabase ? 'supabase-status' : 'external-status')
  const connectionString = input.value.trim()

  if (!connectionString) {
    setStatus(status, 'Paste a connection string first.', 'error')
    return
  }

  setStatus(status, 'Testing connection…')
  const result = await api.testConnection({ connectionString })

  if (!result.ok) {
    const canCreate = flow === 'external' && $('external-create').checked && result.missingDatabase
    if (!canCreate) {
      setStatus(status, result.error || 'Could not connect.', 'error')
      return
    }
  } else {
    setStatus(status, 'Connected.', 'ok')
  }

  state.connectionString = connectionString
  state.createDatabase = flow === 'external' && $('external-create').checked

  configureAdminView({
    flow,
    title: 'Create your administrator account',
    lede: 'These credentials sign you in to the admin portal on this installation.',
    summaryLines: [
      ['Database', isSupabase ? 'Supabase (free plan)' : 'Existing database'],
      ['Server', redactConnection(connectionString)],
    ],
    submitLabel: 'Apply schema & finish',
  })
}

function bindEvents() {
  $('btn-local-intro').addEventListener('click', () => {
    configureAdminView({
      flow: 'local',
      title: 'Confirm local database',
      lede: 'Practice Manager will create a private PostgreSQL database on this computer. Your data stays on this device.',
      summaryLines: [
        ['Database', 'Local PostgreSQL (this computer)'],
        ['Location', friendlyPath(state.dataDir) || 'Application data folder'],
      ],
      submitLabel: 'Set up local database',
    })
  })

  $('btn-advanced').addEventListener('click', () => show('view-advanced'))
  $('btn-advanced-back').addEventListener('click', () => show('view-database'))

  $('link-supabase').addEventListener('click', () => {
    api.openExternal('https://supabase.com/dashboard')
  })

  $('btn-external-test').addEventListener('click', () => testConnection('external-url', 'external-status'))
  $('btn-supabase-test').addEventListener('click', () => testConnection('supabase-url', 'supabase-status'))

  $('btn-external-continue').addEventListener('click', () => continueWithAdvanced('external'))
  $('btn-supabase-continue').addEventListener('click', () => continueWithAdvanced('supabase'))

  $('btn-admin-back').addEventListener('click', () => {
    const flow = state.flow
    state.flow = null
    show(flow === 'local' ? 'view-database' : 'view-advanced')
  })

  $('admin-form').addEventListener('submit', handleAdminSubmit)
  $('btn-finish').addEventListener('click', handleFinish)
  $('btn-quit').addEventListener('click', () => api.quit())
}

async function handleAdminSubmit(event) {
  event.preventDefault()

  const status = $('admin-status')
  const submit = $('btn-admin-submit')
  const username = $('admin-username').value.trim()
  const password = $('admin-password').value
  const confirm = $('admin-confirm').value

  if (!username) {
    setStatus(status, 'Enter an administrator username.', 'error')
    return
  }
  if (password.length < 8) {
    setStatus(status, 'Choose a password of at least 8 characters.', 'error')
    return
  }
  if (password !== confirm) {
    setStatus(status, 'The passwords do not match.', 'error')
    return
  }

  setStatus(status, '')
  submit.disabled = true
  $('progress-log').textContent = ''
  $('progress-title').textContent = state.flow === 'local' ? 'Setting up your local database…' : 'Applying your database schema…'
  show('view-progress')

  const payload = { admin: { username, password } }
  let result
  if (state.flow === 'local') {
    result = await api.setupLocal(payload)
  } else {
    result = await api.setupAdvanced({
      ...payload,
      mode: state.flow,
      connectionString: state.connectionString,
      createDatabase: state.createDatabase,
    })
  }

  submit.disabled = false

  if (!result?.ok) {
    setStatus(status, result?.error || 'Setup failed. Please try again.', 'error')
    show('view-admin')
    return
  }

  $('done-text').textContent = state.flow === 'local'
    ? 'Your local database is ready and Practice Manager is configured.'
    : 'Your database is connected, the schema is applied, and Practice Manager is configured.'
  $('done-error').classList.add('hidden')
  $('btn-finish').disabled = false
  show('view-done')
}

async function handleFinish() {
  const button = $('btn-finish')
  const error = $('done-error')
  button.disabled = true
  error.classList.add('hidden')

  try {
    const result = await api.finish()
    if (result?.ok === false) throw new Error(result.error || 'Practice Manager could not start.')
  } catch (err) {
    error.textContent = err?.message || 'Practice Manager could not start.'
    error.classList.remove('hidden')
    button.disabled = false
  }
}

async function init() {
  if (!api) {
    show('view-unsupported')
    return
  }

  const info = await api.getState()
  state.dataDir = info?.dataDir || ''

  if (!info?.supported) {
    show('view-unsupported')
    return
  }

  api.onProgress((message) => appendProgress(message))
  bindEvents()
  show('view-database')
}

document.addEventListener('DOMContentLoaded', init)
