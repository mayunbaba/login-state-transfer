<template>
  <div class="popup-container">
    <h3>存储数据发送器</h3>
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
            <strong>规则 {{ ri + 1 }}</strong>
            <div class="rule-actions">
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
        <button @click="addRule" class="test-button">添加新规则</button>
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
import { ref, onMounted, computed } from 'vue'

const message = ref('')
const isError = ref(false)
const isLoading = ref(false)
const currentUrl = ref('')
const contentScriptReady = ref(false)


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

onMounted(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    currentUrl.value = tab?.url || '无法获取当前URL'
    await testContentScript()
  } catch (error) {
    console.error('Error getting current tab:', error)
    currentUrl.value = '无法获取当前URL'
  }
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

<style>
.popup-container {
  width: 700px;
  padding: 16px;
  font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
}

.debug-info {
  margin-bottom: 12px;
  padding: 8px;
  background-color: #f8f9fa;
  border-radius: 4px;
  font-size: 12px;
}

.info-item {
  margin-bottom: 4px;
}

.info-item:last-child {
  margin-bottom: 0;
}

.status-ready {
  color: #28a745;
  font-weight: bold;
}

.status-error {
  color: #dc3545;
  font-weight: bold;
}

.url-text {
  word-break: break-all;
  color: #666;
}

.input-group {
  margin-bottom: 12px;
}

.input-group label {
  display: block;
  margin-bottom: 4px;
  font-weight: 500;
  color: #333;
}

.domain-input {
  width: 100%;
  padding: 8px;
  border: 1px solid #ddd;
  border-radius: 4px;
  box-sizing: border-box;
  font-size: 14px;
}

.hint {
  color: #666;
  font-style: italic;
}

.button-group {
  margin-bottom: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.send-button,
.test-button {
  padding: 10px;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-weight: 500;
  font-size: 14px;
  transition: background-color 0.2s;
}

.send-button {
  background-color: #4a90e2;
  color: white;
}

.send-button:hover:not(:disabled) {
  background-color: #357ae8;
}

.send-button:disabled {
  background-color: #ccc;
  cursor: not-allowed;
}

.test-button {
  background-color: #6c757d;
  color: white;
}

.test-button:hover:not(:disabled) {
  background-color: #5a6268;
}

.message {
  padding: 8px;
  border-radius: 4px;
  font-size: 14px;
  white-space: pre-line;
}

.message.success {
  background-color: #d4edda;
  color: #155724;
  border: 1px solid #c3e6cb;
}

.message.error {
  background-color: #f8d7da;
  color: #721c24;
  border: 1px solid #f5c6cb;
}

.debug-data {
  margin-top: 12px;
  padding: 8px;
  background-color: #f5f5f5;
  border-radius: 4px;
  max-height: 200px;
  overflow-y: auto;
}

.debug-data h4 {
  margin: 0 0 8px 0;
  font-size: 12px;
  color: #666;
}

.debug-data pre {
  margin: 0;
  font-size: 10px;
  white-space: pre-wrap;
  word-break: break-all;
}

.rules-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rule-item {
  border: 1px solid #e6e6e6;
  padding: 8px;
  border-radius: 6px;
  background: #fff;
}

.rule-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.rule-actions button.small {
  padding: 6px 8px;
  font-size: 12px;
}

.input-row {
  margin-bottom: 6px
}

.path-rewrite-item {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 6px
}

.small-input {
  width: 32%;
  padding: 6px;
  font-size: 12px
}

.test-button.small {
  padding: 6px 8px;
  font-size: 12px
}
</style>