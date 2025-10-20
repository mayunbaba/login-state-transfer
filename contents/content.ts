
/// <reference types="chrome" />
import type { PlasmoCSConfig } from "plasmo"

export const config: PlasmoCSConfig = {
  matches: [
    "http://localhost:*/*",
    "https://localhost:*/*",
    "http://*.xinjiaoyu.com/*",
    "https://*.xinjiaoyu.com/*"
  ],
  run_at: "document_end",
  all_frames: false
}

// 防止重复注入
if (!window.hasStorageSenderInjected) {
  window.hasStorageSenderInjected = true
  
  console.log("content script 已加载:", window.location.href)

  // 监听来自popup的消息
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // 打印popup传递的信息
    console.log("Content script 接收信息:", request)
    
    if (request.action === "getStorageData") {
      handleGetStorageData(request.targetDomain)
        .then(data => {
          sendResponse({ success: true, data })
        })
        .catch(error => {
          console.error("获取存储信息报错:", error)
          sendResponse({ success: false, error: error.message })
        })
      
      return true // 保持消息通道开放
    }

    if (request.action === 'setStorageData') {
      try {
        console.log("setStorageData 收到数据，准备写入：", request.data)

        // 写入 localStorage
        for (const [k, v] of Object.entries(request.data.localStorage || {})) {
          try {
            localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
          } catch (e) {
            console.warn(`写入 localStorage key ${k} 失败:`, e)
          }
        }

        // 写入 sessionStorage
        for (const [k, v] of Object.entries(request.data.sessionStorage || {})) {
          try {
            sessionStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v))
          } catch (e) {
            console.warn(`写入 sessionStorage key ${k} 失败:`, e)
          }
        }

        // 写入 cookies（需 document.cookie，注意跨域限制）
        if (request.data.cookies && typeof request.data.cookies === 'object') {
          Object.entries(request.data.cookies).forEach(([name, value]) => {
            try {
              document.cookie = `${name}=${encodeURIComponent(String(value))}; path=/;`
            } catch (e) {
              console.warn(`写入 cookie ${name} 失败:`, e)
            }
          })
        }

        // 记录写入后快照，返回给 popup 以便校验
        const after = {
          localStorage: getAllLocalStorage(),
          sessionStorage: getAllSessionStorage(),
          cookies: getAllCookiesSync()
        }

        console.log('写入完成，当前存储快照：', after)
        sendResponse({ success: true, snapshot: after })
      } catch (err) {
        console.error('处理 setStorageData 出错:', err)
        sendResponse({ success: false, error: String(err) })
      }

      return true
    }
    
    if (request.action === "ping") {
      sendResponse({ 
        success: true, 
        message: "Content script is alive",
        url: window.location.href
      })
      return true
    }
  })

  // 发送就绪信号
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      console.log("content script 加载完成")
    })
  } else {
    console.log("content script 加载完成")
  }
}

const handleGetStorageData = async (targetDomain: string): Promise<any> => {
  console.log("存储信息收集中:")
  
  const storageData = {
    localStorage: getAllLocalStorage(),
    sessionStorage: getAllSessionStorage(),
    cookies: getAllCookiesSync(),
    url: window.location.href,
    timestamp: new Date().toISOString(),
    userAgent: navigator.userAgent
  }

  console.log("存储信息收集完成:", storageData)

  return storageData
}

const getAllLocalStorage = (): Record<string, any> => {
  const storage: Record<string, any> = {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key) {
        try {
          storage[key] = localStorage.getItem(key)
        } catch (e) {
          console.warn(`⚠️ Cannot read localStorage key ${key}:`, e)
          storage[key] = null
        }
      }
    }
  } catch (error) {
    console.error("获取localStorage失败:", error)
  }
  return storage
}

const getAllSessionStorage = (): Record<string, any> => {
  const storage: Record<string, any> = {}
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)
      if (key) {
        try {
          storage[key] = sessionStorage.getItem(key)
        } catch (e) {
          console.warn(`⚠️ Cannot read sessionStorage key ${key}:`, e)
          storage[key] = null
        }
      }
    }
  } catch (error) {
    console.error("获取sessionStorage失败:", error)
  }
  return storage
}

const getAllCookiesSync = (): Record<string, string> => {
  const cookies: Record<string, string> = {}
  try {
    const cookieString = document.cookie
    if (cookieString) {
      cookieString.split(";").forEach(cookie => {
        const [name, ...valueParts] = cookie.trim().split("=")
        const value = valueParts.join("=")
        if (name) {
          cookies[name] = decodeURIComponent(value)
        }
      })
    }
  } catch (error) {
    console.error("获取cookie失败:", error)
  }
  return cookies
}

declare global {
  interface Window {
    hasStorageSenderInjected: boolean
  }
}