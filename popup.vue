<template>
  <div class="popup-container">
    <h2>登录态转移器</h2>
    <!-- 当前页面信息 -->
    <div class="debug-info">
      <div class="info-item">
        <strong>当前页面:</strong>
        <span class="url-text">{{ currentUrl }}</span>
      </div>
      <div class="info-item">
        <strong>内容脚本:</strong>
        <span :class="contentScriptStatus.class">{{ contentScriptStatus.text }}</span>
      </div>
    </div>

    <div class="input-group">
      <h4>网站登录态转移规则：</h4>
      <div class="rules-list">
        <div v-for="(r, ri) in webSiteRules" :key="ri" class="rule-item">
          <div class="rule-header">
            <strong>站点 {{ ri + 1 }}</strong>
            <div class="rule-actions" v-if="ri !== 0">
              <button @click="removeRule(ri)" class="test-button small">删除规则</button>
            </div>
          </div>

          <div class="input-row">
            <label>域名匹配 (domain):</label>
            <input v-model="r.domain" type="text" placeholder="xinjiaoyu.com" class="domain-input" />
          </div>
          <div class="input-row">
            <label>默认目标域名 (targetDomain):</label>
            <input v-model="r.targetDomain" type="text" placeholder="http://localhost:8010" class="domain-input" />
          </div>

          <div class="path-rewrite-group">
            <label>Path Rewrite 列表:</label>
            <div v-for="(pr, pi) in r.pathRewrite" :key="pi" class="path-rewrite-item">
              <input v-model="pr.from" type="text" placeholder="/school-management" class="small-input" />
              <input v-model="pr.to" type="text" placeholder="/" class="small-input" />
              <input v-model="pr.targetDomain" type="text" placeholder="(可选覆盖目标域名)" class="small-input" />
              <button @click="removePathRewrite(ri, pi)" class="test-button small">删除</button>
            </div>
            <div style="margin-top:6px">
              <button @click="addPathRewrite(ri)" class="test-button small">添加 pathRewrite</button>
            </div>
          </div>

        </div>
      </div>

      <div style="margin-top:8px; display:flex; gap:8px">
        <button @click="addRule" class="test-button">添加新站点</button>
        <button @click="sendByRules" :disabled="isLoading" class="send-button">
          {{ isLoading ? '处理中...' : '按规则发送并打开' }}
        </button>
      </div>
    </div>
    <!-- 页面提示 -->
    <div v-if="message" class="message" :class="{ error: isError, success: !isError }">
      {{ message }}
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed, onUnmounted } from 'vue'
import { useDraft } from './utils/useDraft'

const message = ref('')
const isError = ref(false)
const isLoading = ref(false)
const currentUrl = ref('')
const contentScriptReady = ref(false)
const pathFrom = ref('')
const pathTo = ref('')


const contentScriptStatus = computed(() => {
  return contentScriptReady.value
    ? { text: '已就绪', class: 'status-ready' }
    : { text: '未连接', class: 'status-error' }
})

const webSiteRules = ref([
  {
    domain: 'xinjiaoyu.com',
    targetDomain: 'http://localhost:8010',
    pathRewrite: [
      { from: '/school-management', to: '/', targetDomain: 'http://localhost:8012' }
    ]
  }
])

const draft = useDraft('popup', { webSiteRules, pathFrom, pathTo })

onMounted(async () => {
  try {
    // load draft first so inputs are populated before other init
    try { draft.load() } catch (e) {}

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    currentUrl.value = tab?.url || '无法获取当前URL'
    await testContentScript()
  } catch (error) {
    console.error('Error getting current tab:', error)
    currentUrl.value = '无法获取当前URL'
  }
})

onUnmounted(() => {
  try {
    draft.stop()
  } catch (e) {}
})

function addRule() {
  webSiteRules.value.push({ domain: '', targetDomain: '', pathRewrite: [] })
}

function removeRule(index) {
  if (index >= 0 && index < webSiteRules.value.length) webSiteRules.value.splice(index, 1)
}

function addPathRewrite(ruleIndex) {
  const r = webSiteRules.value[ruleIndex]
  if (!r) return
  if (!Array.isArray(r.pathRewrite)) r.pathRewrite = []
  r.pathRewrite.push({ from: '', to: '/', targetDomain: '' })
}

function removePathRewrite(ruleIndex, pathIndex) {
  const r = webSiteRules.value[ruleIndex]
  if (!r || !Array.isArray(r.pathRewrite)) return
  if (pathIndex >= 0 && pathIndex < r.pathRewrite.length) r.pathRewrite.splice(pathIndex, 1)
}

// 依据规则发送并打开（更完整流程）
async function sendByRules() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab?.url) throw new Error('无法获取当前页面 URL')
    const u = new URL(tab.url)
    const fullPath = u.pathname + u.search + u.hash

    const rule = (webSiteRules.value || []).find(r => u.hostname.includes(r.domain))
    if (!rule) {
      showMessage('未找到匹配的站点规则', true)
      return
    }

    // find path-specific rewrite (first match)
    let matched = null
    if (Array.isArray(rule.pathRewrite)) {
      for (const pr of rule.pathRewrite) {
        if (pr && pr.from && fullPath.startsWith(pr.from)) {
          matched = pr
          break
        }
      }
    }

    const chosenTargetDomain = (matched && matched.targetDomain) || rule.targetDomain
    if (!chosenTargetDomain) {
      showMessage('规则未指定 targetDomain，请在规则中填写目标域名', true)
      return
    }

    const rewrittenPath = matched ? applyPathRewrite(fullPath, matched.from, matched.to || '/') : fullPath

    // 获取原页面存储
    let response
    try {
      response = await chrome.tabs.sendMessage(tab.id, { action: 'getStorageData', targetDomain: chosenTargetDomain })
    } catch (err) {
      console.error('getStorageData failed', err)
    }

    if (!response?.success) throw new Error(response?.error || '获取存储失败')

    // 打开目标页面后台写入
    const newTab = await chrome.tabs.create({ url: chosenTargetDomain, active: false })
    await new Promise((resolve) => {
      const listener = (tabId, changeInfo) => {
        if (tabId === newTab.id && changeInfo.status === 'complete') {
          chrome.tabs.onUpdated.removeListener(listener)
          resolve()
        }
      }
      chrome.tabs.onUpdated.addListener(listener)
    })

    let setResp
    try {
      setResp = await chrome.tabs.sendMessage(newTab.id, { action: 'setStorageData', data: response.data })
    } catch (err) {
      console.error('setStorageData failed', err)
    }

    const targetUrl = new URL(rewrittenPath, chosenTargetDomain)
    await chrome.tabs.update(newTab.id, { active: true, url: targetUrl.toString() })

  } catch (e) {
    console.error('sendByRules failed', e)
    showMessage('按规则发送失败: ' + (e.message || String(e)), true)
  }
}

// 应用 pathRewrite（支持 "from=>to" 规则）
function applyPathRewrite(path, from, to) {
  const ruleFrom = (from || '').trim()
  const ruleTo = (to || '').trim()
  if (!ruleFrom) return path
  if (ruleFrom && path.startsWith(ruleFrom)) {
    const suffix = path.slice(ruleFrom.length)
    if (ruleTo.endsWith('/') && suffix.startsWith('/')) {
      return ruleTo + suffix.slice(1)
    }
    return ruleTo + suffix
  }
  return path
}

const testContentScript = async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

    if (!tab?.id) {
      throw new Error('无法获取当前标签页')
    }

    const response = await chrome.tabs.sendMessage(tab.id, { action: 'ping' })

    if (response?.success) {
      contentScriptReady.value = true
      showMessage(`✅ 内容脚本连接正常: ${response.url}`)
    } else {
      throw new Error('内容脚本未正确响应')
    }
  } catch (error) {
    console.error('Content script test failed:', error)
    contentScriptReady.value = false
    showMessage(`❌ 内容脚本未就绪: ${error.message}`, true)
  }
}

const showMessage = (msg, error = false) => {
  message.value = msg
  isError.value = error
  setTimeout(() => {
    message.value = ''
  }, 5000)
}
</script>

<style lang="less">
@bg: #f4f6f8;
@card-bg: #ffffff;
@muted: #687076;
@accent: #2f80ed;
@accent-dark: #1f66d0;
@danger: #e74c3c;
@success: #28a745;
@radius: 10px;
@padding: 16px;

.popup-container {
  width: 720px;
  max-width: 100%;
  padding: @padding;
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft Yahei', sans-serif;
  background: linear-gradient(180deg, @bg 0%, lighten(@bg, 2%) 100%);
  color: #222;
  border-radius: 12px;
  box-shadow: 0 12px 30px rgba(27,31,35,0.08);
}

.debug-info {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
  padding: 10px 12px;
  background-color: fade(@card-bg, 95%);
  border-radius: 8px;
  border: 1px solid rgba(34,34,34,0.04);
  font-size: 13px;
  align-items: center;

  .info-item { display:flex; gap:8px; align-items:center }
  .url-text { word-break: break-all; color: @muted; font-size:13px }

  .status-ready { color: @success; font-weight:600 }
  .status-error { color: @danger; font-weight:600 }
}

.input-group { margin-bottom: 12px }
.input-group h4 { margin:0 0 8px 0; font-size:15px }

// Rule cards
.rules-list {
  display: flex;
  flex-direction: column;
  gap: 12px;

  .rule-item {
    background: @card-bg;
    border-radius: @radius;
    padding: 12px;
    border: 1px solid rgba(34,34,34,0.06);
    box-shadow: 0 6px 18px rgba(31,36,41,0.04);
    transition: transform .12s ease, box-shadow .12s ease;

    // &:hover { transform: translateY(-4px); box-shadow: 0 10px 24px rgba(31,36,41,0.06) }

    .rule-header { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px }
    .rule-actions { display:flex; gap:8px }
  }
}

.input-row { margin-bottom:8px; display:flex; gap:8px; align-items:center }
.input-row label { width:160px; color:@muted; font-size:13px }

// Inputs
.domain-input,
.small-input,
input[type="text"] {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid rgba(34,34,34,0.09);
  outline: none;
  background: #fff;
  box-sizing: border-box;
  transition: box-shadow .12s ease, border-color .12s ease;
  font-size: 13px;

  &:focus {
    border-color: @accent;
    box-shadow: 0 6px 18px fade(@accent, 90%);
  }
}

.domain-input { width:100% }
.small-input { flex: 1; min-width: 0 }

.path-rewrite-item { display:flex; gap:8px; align-items:center; margin-top:6px }

// Buttons
.send-button,
.test-button {
  padding: 10px 14px;
  border-radius: 8px;
  border: none;
  cursor: pointer;
  font-weight:600;
  font-size: 13px;
  transition: transform .08s ease, box-shadow .08s ease, background-color .12s ease;
}

.send-button {
  background: @accent;
  color: #fff;
  box-shadow: 0 8px 18px rgba(47,128,237,0.18);

  &:hover { background: @accent-dark; transform: translateY(-1px) }
  &:disabled { background: fade(@accent, 60%); cursor:not-allowed; box-shadow:none }
}

.test-button {
  background: #6c757d;
  color: #fff;
  &:hover { background: darken(#6c757d,6%) }
}

.test-button.small, .test-button.small:hover { padding:6px 8px; font-size:12px }
.rule-actions .test-button.small { background: #ef5350 }

.message {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  font-size: 13px;
  white-space: pre-line;
  border: 1px solid rgba(34,34,34,0.05);

  &.success { background: fade(@success, 96%); color: darken(@success, 20%); border-color: fade(@success, 80%) }
  &.error { background: fade(@danger, 96%); color: darken(@danger, 12%); border-color: fade(@danger, 80%) }
}

.debug-data { margin-top:12px; font-size:12px }

// Responsive: stack small inputs on narrow screens
@media (max-width: 560px) {
  .popup-container { padding: 12px }
  .input-row { flex-direction: column; align-items:flex-start }
  .input-row label { width:100%; margin-bottom:6px }
  .path-rewrite-item { flex-direction: column; align-items:flex-start }
  .small-input { width:100% }
  .rules-list { gap:10px }
}

</style>