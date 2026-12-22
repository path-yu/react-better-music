import { useCallback, useEffect, useRef, useState } from 'react'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { Loader2, RefreshCw, Smartphone, X } from 'lucide-react'
import {
  Button,
  Modal,
  Tabs,
  TabsContent,
} from '@pikoloo/darwin-ui'
import {
  fetchQrImage,
  fetchQrKey,
  fetchQrStatus,
} from '../../api'
import { toast } from '../../lib/toast'
import {clearApiCache } from '../../lib/http'
import { saveLoginCookie } from '../../lib/session'
import { useUserStore } from '../../store/user'

interface LoginModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type LoginMode = 'captcha' | 'qr'
type QrStatus = 800 | 801 | 802 | 803 | 0

const STATUS_TEXT: Record<number, MessageDescriptor> = {
  800: msg`二维码已失效`,
  801: msg`等待扫码`,
  802: msg`扫码成功，请在手机上确认`,
  803: msg`授权登录成功`,
}

// const PHONE_PATTERN = /^1[3-9]\d{9}$/

// function responseMessage(res: { code: number; [key: string]: unknown }) {
//   const message =
//     (typeof res.message === 'string' && res.message) ||
//     (typeof res.msg === 'string' && res.msg) ||
//     ''
//   if (!message) return undefined
//   return apiErrorMessage(new Error(message), '') || undefined
// }

// function requestErrorMessage(error: unknown, fallback: string) {
//   return error instanceof ApiError
//     ? apiErrorMessage(error, fallback)
//     : fallback
// }

export function LoginModal({ open, onOpenChange }: LoginModalProps) {
  const { i18n } = useLingui()
  const [mode, setMode] = useState<LoginMode>('qr')
  // const [captcha, setCaptcha] = useState('')
  const [countdown, setCountdown] = useState(0)
  // const [loggingIn, setLoggingIn] = useState(false)

  const [qrImage, setQrImage] = useState('')
  const [status, setStatus] = useState<QrStatus>(0)
  const [loading, setLoading] = useState(false)
  const timerRef = useRef<number | null>(null)
  const cancelledRef = useRef(false)
  // AppShell passes a new callback on every render. Depending on it restarted
  // the QR flow (a new code, invalidating one the user was scanning) whenever
  // the shell re-rendered.
  const onOpenChangeRef = useRef(onOpenChange)
  useEffect(() => {
    onOpenChangeRef.current = onOpenChange
  }, [onOpenChange])

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const start = useCallback(async () => {
    cancelledRef.current = false
    stopTimer()
    setLoading(true)
    setQrImage('')
    setStatus(0)
    try {
      const key = await fetchQrKey()
      const image = await fetchQrImage(key)
      if (cancelledRef.current) return
      setQrImage(image)
      setLoading(false)

      const poll = async () => {
        if (cancelledRef.current) return
        try {
          const result = await fetchQrStatus(key)
          if (cancelledRef.current) return
          setStatus(result.code as QrStatus)
          if (result.code === 803) {
            if (typeof result.cookie === 'string' && result.cookie) {
              saveLoginCookie(result.cookie)
            }
            clearApiCache()
            onOpenChangeRef.current(false)
            toast.success(i18n._(msg`登录成功`))
            void useUserStore
              .getState()
              .initSession()
              .catch(() => {})
            return
          }
          if (result.code === 800) return
          timerRef.current = window.setTimeout(poll, 1200)
        } catch {
          if (!cancelledRef.current) timerRef.current = window.setTimeout(poll, 1600)
        }
      }

      timerRef.current = window.setTimeout(poll, 1200)
    } catch {
      if (!cancelledRef.current) {
        setLoading(false)
        toast.error(i18n._(msg`获取二维码失败，请检查本地 API 服务是否启动`))
      }
    }
  }, [stopTimer, i18n])

  // Reset to the verification-code login every time the modal opens.
  useEffect(() => {
    if (open) return
    setMode('qr')
    setCountdown(0)
    setQrImage('')
    setStatus(0)
    setLoading(false)
  }, [open])

  // Only fetch and poll the QR code while the QR tab is actually visible.
  useEffect(() => {
    if (!open || mode !== 'qr') {
      cancelledRef.current = true
      stopTimer()
      return
    }
    void start()
    return () => {
      cancelledRef.current = true
      stopTimer()
    }
  }, [open, mode, start, stopTimer])

  useEffect(() => {
    if (countdown <= 0) return
    const timer = window.setTimeout(() => setCountdown((value) => value - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown])


  // const handleSendCaptcha = async () => {
  //   if (!phoneValid) {
  //     toast.warning(i18n._(msg`请输入正确的 11 位手机号`))
  //     return
  //   }
  //   if (countdown > 0 || sending) return
  //   setSending(true)
  //   setErrorMessage('')
  //   try {
  //     const res = await sendCaptcha(phone)
  //     if (res.code === 200) {
  //       toast.success(i18n._(msg`验证码已发送，请查收短信`))
  //       setCountdown(60)
  //     } else {
  //       const message = responseMessage(res) ?? i18n._(msg`验证码发送失败`)
  //       setErrorMessage(message)
  //       toast.error(message)
  //     }
  //   } catch (error) {
  //     const message = requestErrorMessage(
  //       error,
  //       i18n._(msg`验证码发送失败，请稍后重试`),
  //     )
  //     setErrorMessage(message)
  //     toast.error(message)
  //   } finally {
  //     setSending(false)
  //   }
  // }

  // const handleCellphoneLogin = async () => {
  //   if (!phoneValid) {
  //     toast.warning(i18n._(msg`请输入正确的 11 位手机号`))
  //     return
  //   }
  //   if (!captcha.trim()) {
  //     toast.warning(i18n._(msg`请输入验证码`))
  //     return
  //   }
  //   if (loggingIn) return
  //   setLoggingIn(true)
  //   setErrorMessage('')
  //   try {
  //     const res = await loginByCellphone(phone, captcha.trim())
  //     if (res.code === 200) {
  //       if (typeof res.cookie === 'string' && res.cookie) {
  //         saveLoginCookie(res.cookie)
  //       }
  //       clearApiCache()
  //       onOpenChange(false)
  //       toast.success(i18n._(msg`登录成功`))
  //       void useUserStore
  //         .getState()
  //         .initSession()
  //         .catch(() => {})
  //     } else {
  //       const message =
  //         responseMessage(res) ?? i18n._(msg`登录失败，请检查手机号或验证码`)
  //       setErrorMessage(message)
  //       toast.error(message)
  //     }
  //   } catch (error) {
  //     const message = requestErrorMessage(
  //       error,
  //       i18n._(msg`登录失败，请稍后重试`),
  //     )
  //     setErrorMessage(message)
  //     toast.error(message)
  //   } finally {
  //     setLoggingIn(false)
  //   }
  // }

  return (
    <Modal
      isOpen={open}
      onClose={() => onOpenChange(false)}
      title={i18n._(msg`登录`)}
      size="sm"
      glass
      className="login-modal relative"
    >
      {/* darwin's Modal only ships the macOS traffic-light dot as its close
          control (hidden for this dialog via `.login-modal`); the explicit ×
          below is the close control. */}
      <button
        type="button"
        aria-label={i18n._(msg`关闭`)}
        title={i18n._(msg`关闭`)}
        onClick={() => onOpenChange(false)}
        className="pressable absolute right-3 top-1 z-10 flex h-7 w-7 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-black/5 hover:text-ink-1 dark:hover:bg-white/10"
      >
        <X className="h-4 w-4" />
      </button>
      <Tabs
        value={mode}
        onValueChange={(value) => {
          setMode(value as LoginMode)
          // setErrorMessage('')
        }}
        className="w-full"
      >
        {/* <TabsList>
          <TabsTrigger value="captcha" icon={<Smartphone className="h-3.5 w-3.5" />}>
            <Trans>验证码登录</Trans>
          </TabsTrigger>
          <TabsTrigger value="qr" icon={<QrCode className="h-3.5 w-3.5" />}>
            <Trans>扫码登录</Trans>
          </TabsTrigger>
        </TabsList> */}

        {/* <TabsContent value="captcha" className="mt-4">
          <form
            className="flex flex-col gap-3.5 pb-1"
            onSubmit={(event) => {
              event.preventDefault()
              void handleCellphoneLogin()
            }}
          >
            <div>
              <p className="mb-1.5 text-[11px] text-ink-3">
                <Trans>手机号</Trans>
              </p>
              <Input
                value={phone}
                onChange={(event) => {
                  setPhone(event.target.value.replace(/\D/g, '').slice(0, 11))
                  setErrorMessage('')
                }}
                placeholder={i18n._(msg`请输入手机号`)}
                inputMode="numeric"
                autoComplete="tel"
                leftIcon={<Smartphone className="h-3.5 w-3.5" />}
              />
            </div>

            <div>
              <p className="mb-1.5 text-[11px] text-ink-3">
                <Trans>验证码</Trans>
              </p>
              <div className="flex items-center gap-2">
                <Input
                  value={captcha}
                  onChange={(event) => {
                    setCaptcha(event.target.value.replace(/\D/g, '').slice(0, 6))
                    setErrorMessage('')
                  }}
                  placeholder={i18n._(msg`请输入验证码`)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  wrapperClassName="min-w-0 flex-1"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="default"
                  className="shrink-0"
                  disabled={!phoneValid || countdown > 0 || sending}
                  loading={sending}
                  onClick={() => void handleSendCaptcha()}
                >
                  {countdown > 0 ? (
                    <Trans>{countdown}s 后重发</Trans>
                  ) : (
                    <Trans>发送验证码</Trans>
                  )}
                </Button>
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              fullWidth
              className="mt-1"
              loading={loggingIn}
              loadingText={i18n._(msg`登录中…`)}
              disabled={!phoneValid || !captcha.trim() || loggingIn}
            >
              <Trans>登录</Trans>
            </Button>

            {errorMessage ? (
              <div
                role="alert"
                className="rounded-[10px] border border-danger/15 bg-danger/10 px-3 py-2 text-[12px] leading-relaxed text-danger dark:text-danger"
              >
                {errorMessage}
              </div>
            ) : null}

            <p className="text-center text-[11px] leading-relaxed text-ink-4">
              <Trans>未注册的手机号登录后将自动创建账号</Trans>
            </p>
          </form>
        </TabsContent> */}

        <TabsContent value="qr" className="mt-4">
          <div className="flex flex-col items-center pb-1">
            <div className="qr-surface relative flex h-[min(210px,70vw)] w-[min(210px,70vw)] items-center justify-center overflow-hidden rounded-[18px] border border-black/8 bg-white">
              {loading && <Loader2 className="h-7 w-7 animate-spin text-ink-4" />}
              {!loading && qrImage && (
                <img
                  src={qrImage}
                  alt={i18n._(msg`登录二维码`)}
                  className="h-[min(200px,66vw)] w-[min(200px,66vw)]"
                />
              )}
              {!loading && status === 800 && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 text-white backdrop-blur-sm">
                  <p className="text-[13px]">
                    <Trans>二维码已失效</Trans>
                  </p>
                  <Button size="sm" variant="primary" onClick={() => void start()}>
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    <Trans>刷新</Trans>
                  </Button>
                </div>
              )}
            </div>

            <p className="mt-5 flex items-center gap-1.5 text-[13px] text-ink-3">
              <Smartphone className="h-4 w-4" />
              <span>
                <Trans>使用网易云音乐 App 扫码登录</Trans>
              </span>
            </p>
            <p className="mt-1 h-4 text-[12px] text-ink-4">
              {STATUS_TEXT[status] ? i18n._(STATUS_TEXT[status]) : ''}
            </p>

            <p className="mt-3 max-w-[260px] text-center text-[11px] leading-relaxed text-ink-4">
              <Trans>若二维码无法加载，请确认本地 API 服务已启动</Trans>
            </p>
          </div>
        </TabsContent>
      </Tabs>
    </Modal>
  )
}
