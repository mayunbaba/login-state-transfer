<template>
  <div class="popup-container">
    <h3>存储数据发送器</h3>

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
      <label for="domain">目标域名:</label>
      <input id="domain" v-model="targetDomain" type="text" placeholder="http://localhost:8010" class="domain-input" />
    </div>

    <div class="input-group">
      <label for="pathFrom">pathRewrite From:</label>
      <input id="pathFrom" v-model="pathFrom" type="text" placeholder="/school-management"
        class="domain-input" />
    </div>
    <div class="input-group">
      <label for="pathTo">pathRewrite To:</label>
      <input id="pathTo" v-model="pathTo" type="text" placeholder="/"
        class="domain-input" />
    </div>

    <div class="input-group">
      <label for="rules">网站规则 (JSON)：</label>
      <textarea id="rules" v-model="rulesText" rows="6" class="domain-input" style="height:120px; font-family: monospace; white-space: pre-wrap"></textarea>
      <small class="hint">示例：
        [{
          "domain": "xinjiaoyu.com",
          "targetDomain": "http://localhost:8010",
          "pathRewrite": [
            { "from": "/school-management", "to": "/", "targetDomain": "http://localhost:8012" },
            { "from": "/studentManage", "to": "/", "targetDomain": "http://localhost:8011" }
          ]
        }]
      </small>
      <div style="margin-top:8px; display:flex; gap:8px">
        <button @click="saveRules" class="test-button">保存规则</button>
        <button @click="sendByRules" class="send-button">按规则发送并打开</button>
      </div>
    </div>

    <div class="button-group">
      <button @click="testContentScript" class="test-button">
        测试内容脚本
      </button>
      <button @click="sendStorageData" :disabled="!targetDomain || isLoading" class="send-button">
        {{ isLoading ? '处理中...' : '发送并打开' }}
      </button>
    </div>

    <div v-if="message" class="message" :class="{ error: isError, success: !isError }">
      {{ message }}
    </div>

    <div v-if="debugData" class="debug-data">
      <h4>调试数据:</h4>
      <pre>{{ debugData }}</pre>
    </div>
  </div>
</template>

<script setup>
import { ref, onMounted, computed, watch } from 'vue'

const targetDomain = ref('')
const pathFrom = ref('')
const pathTo = ref('')
const message = ref('')
const isError = ref(false)
const isLoading = ref(false)
const currentUrl = ref('')
const debugData = ref('')
const contentScriptReady = ref(false)


const contentScriptStatus = computed(() => {
  return contentScriptReady.value
    ? { text: '已就绪', class: 'status-ready' }
    : { text: '未连接', class: 'status-error' }
})

const webSiteRules = ref([])
const rulesText = ref('')

onMounted(async () => {
  // 先加载上次保存的配置（如果有）
  try {
  const res = await chrome.storage.local.get(['targetDomain', 'pathFrom', 'pathTo', 'webSiteRules'])
    if (res?.targetDomain) targetDomain.value = res.targetDomain
    if (res?.pathFrom) pathFrom.value = res.pathFrom
    if (res?.pathTo) pathTo.value = res.pathTo
    if (res?.webSiteRules) {
      webSiteRules.value = res.webSiteRules
      try {
        rulesText.value = JSON.stringify(res.webSiteRules, null, 2)
      } catch (e) {
        rulesText.value = String(res.webSiteRules)
      }
    }
  } catch (e) {
    console.warn('加载本地配置失败:', e)
  }

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    currentUrl.value = tab?.url || '无法获取当前URL'
    await testContentScript()
  } catch (error) {
    console.error('Error getting current tab:', error)
    currentUrl.value = '无法获取当前URL'
  }
})

// 自动保存配置：当用户修改 targetDomain 或 pathRewrite 时保存到 chrome.storage.local
watch([targetDomain, pathFrom, pathTo], async () => {
  try {
    await chrome.storage.local.set({ targetDomain: targetDomain.value, pathFrom: pathFrom.value, pathTo: pathTo.value })
  } catch (e) {
    console.warn('保存配置失败:', e)
  }
})

async function saveRules() {
  try {
    const parsed = JSON.parse(rulesText.value || '[]')
    webSiteRules.value = parsed
    await chrome.storage.local.set({ webSiteRules: parsed })
    showMessage('规则已保存')
  } catch (e) {
    console.error('保存规则失败:', e)
    showMessage('规则格式错误，保存失败', true)
  }
}

// 依据规则发送并打开（更完整流程）
async function sendByRules() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab?.url) throw new Error('无法获取当前页面 URL')
    const u = new URL(tab.url)
    const fullPath = u.pathname + u.search + u.hash

    // find matching site rule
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

    const chosenTargetDomain = (matched && matched.targetDomain) || rule.targetDomain || targetDomain.value
    if (!chosenTargetDomain) {
      showMessage('规则未指定 targetDomain，请检查规则或手动填写目标域名', true)
      return
    }

    const rewrittenPath = matched ? applyPathRewrite(fullPath, matched.from, matched.to || '/') : fullPath

    // 获取原页面存储
    let response
    try {
      response = await chrome.tabs.sendMessage(tab.id, { action: 'getStorageData', targetDomain: chosenTargetDomain })
    } catch (err) {
      response = await new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, { action: 'getStorageData', targetDomain: chosenTargetDomain }, (res) => {
          if (chrome.runtime.lastError) resolve({ success: false, error: chrome.runtime.lastError.message })
          else resolve(res)
        })
      })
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
      setResp = await new Promise((resolve) => {
        chrome.tabs.sendMessage(newTab.id, { action: 'setStorageData', data: response.data }, (res) => {
          if (chrome.runtime.lastError) resolve({ success: false, error: chrome.runtime.lastError.message })
          else resolve(res)
        })
      })
    }

    if (setResp?.snapshot) debugData.value = JSON.stringify(setResp.snapshot, null, 2)

    const targetUrl = new URL(rewrittenPath, chosenTargetDomain)
    await chrome.tabs.update(newTab.id, { active: true, url: targetUrl.toString() })

  } catch (e) {
    console.error('sendByRules failed', e)
    showMessage('按规则发送失败: ' + (e.message || String(e)), true)
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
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

const sendStorageData = async () => {
  if (!targetDomain.value) {
    showMessage('请输入目标域名', true)
    return
  }

  isLoading.value = true
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

    if (!tab?.id || !tab?.url) {
      throw new Error('无法获取当前页面信息')
    }

    console.log('准备发送 getStorageData 给 tab', tab.id, tab.url)
    // 打印要发送的数据大小/keys 供调试
    // 使用 try/catch + callback 回退，以便捕获 chrome.runtime.lastError
    let response
    try {
      response = await chrome.tabs.sendMessage(tab.id, {
        action: 'getStorageData',
        targetDomain: targetDomain.value
      })
      console.log('sendMessage promise resolved, response:', response)
    } catch (err) {
      console.warn('sendMessage promise rejected, will try callback style, err:', err)
      // callback fallback
      response = await new Promise((resolve) => {
        try {
          chrome.tabs.sendMessage(tab.id, { action: 'getStorageData', targetDomain: targetDomain.value }, (res) => {
            if (chrome.runtime.lastError) {
              console.error('sendMessage callback lastError:', chrome.runtime.lastError)
              resolve({ success: false, error: chrome.runtime.lastError.message })
            } else {
              console.log('sendMessage callback response:', res)
              resolve(res)
            }
          })
        } catch (e) {
          console.error('sendMessage callback threw:', e)
          resolve({ success: false, error: String(e) })
        }
      })
    }

    if (response?.success) {
      const currentUrlObj = new URL(tab.url)
      // 合并 pathname、search 和 hash
      const fullPath = currentUrlObj.pathname + currentUrlObj.search + currentUrlObj.hash
  const rewrittenPath = applyPathRewrite(fullPath, pathFrom.value, pathTo.value)
      const targetUrl = new URL(rewrittenPath, targetDomain.value)

      // 创建新标签页为后台打开（active: false），这样 popup 不会在新页面打开时自动关闭
      const newTab = await chrome.tabs.create({ url: targetDomain.value, active: false })

      // 等待新标签页加载完成（status === 'complete'）
      await new Promise((resolve) => {
        const listener = (tabId, changeInfo) => {
          if (tabId === newTab.id && changeInfo.status === 'complete') {
            chrome.tabs.onUpdated.removeListener(listener)
            resolve()
          }
        }
        chrome.tabs.onUpdated.addListener(listener)
      })

      console.log('新页面加载完成，开始发送 setStorageData 到 newTab:', newTab.id)
      // 发送写入请求到新标签页（并捕获返回）
      let setResp
      try {
        setResp = await chrome.tabs.sendMessage(newTab.id, { action: 'setStorageData', data: response.data })
        console.log('setStorageData promise resolved:', setResp)
      } catch (err) {
        console.warn('setStorageData promise rejected, 尝试 callback 风格, err:', err)
        setResp = await new Promise((resolve) => {
          try {
            chrome.tabs.sendMessage(newTab.id, { action: 'setStorageData', data: response.data }, (res) => {
              if (chrome.runtime.lastError) {
                console.error('setStorageData callback lastError:', chrome.runtime.lastError)
                resolve({ success: false, error: chrome.runtime.lastError.message })
              } else {
                console.log('setStorageData callback response:', res)
                resolve(res)
              }
            })
          } catch (e) {
            console.error('setStorageData callback threw:', e)
            resolve({ success: false, error: String(e) })
          }
        })
      }

      // 在 popup 中显示写入后的快照，便于调试（避免 popup 因页面聚焦而关闭）
      if (setResp?.snapshot) {
        debugData.value = JSON.stringify(setResp.snapshot, null, 2)
      } else if (setResp?.success === false) {
        debugData.value = JSON.stringify({ error: setResp.error || '未知错误' }, null, 2)
      }

      // 激活并导航到最终 targetUrl，让用户看到目标页面
      await chrome.tabs.update(newTab.id, { active: true, url: targetUrl.toString() })
      // debugData.value = JSON.stringify(response.data, null, 2)
    } else {
      throw new Error(response?.error || '获取存储数据失败')
    }
  } catch (error) {
    console.error('Error in sendStorageData:', error)

    let errorMessage = error.message
    if (error.message.includes('Receiving end does not exist') || error.message.includes('Could not establish connection')) {
      errorMessage = '内容脚本未正确加载。请确保：\n1. 刷新当前页面\n2. 内容脚本有权限访问该页面\n3. 检查浏览器控制台错误信息'
    }

    showMessage(`❌ 操作失败: ${errorMessage}`, true)
  } finally {
    isLoading.value = false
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
  width: 400px;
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
</style>