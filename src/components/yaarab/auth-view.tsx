'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/hooks/use-toast'
import type { AuthUser } from '@/types/ecg'
import { ArrowLeft, Building2, HeartPulse, Lock, Mail, RotateCcw, ShieldCheck, Stethoscope, UserRound } from 'lucide-react'
import { EcgLine, AiecgLogo } from './ecg-visuals'

const SPECIALTIES = [
  'Cardiology',
  'Internal Medicine',
  'Emergency Medicine',
  'Critical Care',
  'Family Medicine',
  'Diagnostic Radiology',
  'Other',
]

/** Resend cooldown countdown (60s) shared by every OTP step. */
function useResendCooldown() {
  const [left, setLeft] = useState(0)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    if (left <= 0 && timer.current) {
      clearInterval(timer.current)
      timer.current = null
    } else if (left > 0 && !timer.current) {
      timer.current = setInterval(() => setLeft((l) => l - 1), 1000)
    }
  }, [left])
  const start = (s = 60) => setLeft(s)
  return { left, start }
}

export function AuthView({
  onAuthed,
  onBack,
}: {
  onAuthed: (user: AuthUser) => void
  onBack: () => void
}) {
  const { toast } = useToast()
  const [tab, setTab] = useState<'login' | 'register' | 'forgot'>('login')
  const [loading, setLoading] = useState(false)

  // ---- login state ----
  const [loginEmail, setLoginEmail] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [loginOtp, setLoginOtp] = useState('')
  const [loginOtpStep, setLoginOtpStep] = useState(false) // step 2: enter code

  // ---- register state ----
  const [doctorName, setDoctorName] = useState('')
  const [hospitalName, setHospitalName] = useState('')
  const [specialty, setSpecialty] = useState<string>('')
  const [regEmail, setRegEmail] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regPassword2, setRegPassword2] = useState('')
  const [regOtp, setRegOtp] = useState('')
  const [regOtpStep, setRegOtpStep] = useState(false) // step 2: enter code

  // ---- forgot/reset state ----
  const [forgotEmail, setForgotEmail] = useState('')
  const [resetOtp, setResetOtp] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newPassword2, setNewPassword2] = useState('')

  const cooldown = useResendCooldown()

  async function api(path: string, body: unknown): Promise<{ res: Response; data: Record<string, unknown> }> {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    return { res, data }
  }

  // ------------------------------------------------------------ login

  async function submitLogin(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    try {
      // step 1: password -> server sends OTP; step 2: password + otp -> session
      const { res, data } = await api('/api/auth/login', {
        email: loginEmail,
        password: loginPassword,
        ...(loginOtpStep && loginOtp ? { otp: loginOtp } : {}),
      })
      if (!res.ok) {
        toast({ title: 'Sign-in failed', description: String(data.error || 'Check your details'), variant: 'destructive' })
        return
      }
      if (data.otpRequired) {
        setLoginOtpStep(true)
        cooldown.start()
        toast({ title: 'Verification code sent', description: 'Enter the 6-digit code we emailed you' })
        return
      }
      onAuthed(data.user as AuthUser)
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  async function resendLoginOtp() {
    setLoading(true)
    try {
      const { res, data } = await api('/api/auth/login', { email: loginEmail, password: loginPassword })
      if (!res.ok) {
        toast({ title: 'Could not resend', description: String(data.error || ''), variant: 'destructive' })
        return
      }
      if (data.otpRequired) {
        cooldown.start()
        toast({ title: 'New code sent', description: 'Check your email inbox' })
      }
    } finally {
      setLoading(false)
    }
  }

  // ------------------------------------------------------------ register

  async function submitRegister(e?: React.FormEvent) {
    e?.preventDefault()
    if (regPassword !== regPassword2) {
      toast({ title: 'Passwords do not match', variant: 'destructive' })
      return
    }
    setLoading(true)
    try {
      if (!regOtpStep) {
        // step 1: send the verification code for this email
        const { res, data } = await api('/api/auth/otp/send', { email: regEmail, purpose: 'verify_email' })
        if (!res.ok) {
          toast({ title: 'Could not send the code', description: String(data.error || ''), variant: 'destructive' })
          return
        }
        setRegOtpStep(true)
        cooldown.start()
        toast({ title: 'Verification code sent', description: `Enter the 6-digit code sent to ${regEmail}` })
        return
      }
      // step 2: create the account with the code
      const { res, data } = await api('/api/auth/register', {
        doctorName,
        hospitalName,
        specialty: specialty || '',
        email: regEmail,
        password: regPassword,
        otp: regOtp,
      })
      if (!res.ok) {
        toast({ title: 'Account creation failed', description: String(data.error || 'Check your details'), variant: 'destructive' })
        return
      }
      toast({ title: 'Welcome to AIECG', description: 'Your account was created successfully' })
      onAuthed(data.user as AuthUser)
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  async function resendRegisterOtp() {
    setLoading(true)
    try {
      const { res, data } = await api('/api/auth/otp/send', { email: regEmail, purpose: 'verify_email' })
      if (!res.ok) {
        toast({ title: 'Could not resend', description: String(data.error || ''), variant: 'destructive' })
        return
      }
      cooldown.start()
      toast({ title: 'New code sent', description: 'Check your email inbox' })
    } finally {
      setLoading(false)
    }
  }

  // ------------------------------------------------------------ forgot / reset

  async function submitForgot(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    try {
      const { res, data } = await api('/api/auth/forgot-password', { email: forgotEmail })
      if (!res.ok) {
        toast({ title: 'Could not send the code', description: String(data.error || ''), variant: 'destructive' })
        return
      }
      cooldown.start()
      toast({ title: 'Reset code sent', description: 'If this email is registered, a reset code is on its way' })
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  async function submitReset(e?: React.FormEvent) {
    e?.preventDefault()
    if (newPassword !== newPassword2) {
      toast({ title: 'Passwords do not match', variant: 'destructive' })
      return
    }
    setLoading(true)
    try {
      const { res, data } = await api('/api/auth/reset-password', {
        email: forgotEmail,
        otp: resetOtp,
        newPassword,
      })
      if (!res.ok) {
        toast({ title: 'Reset failed', description: String(data.error || ''), variant: 'destructive' })
        return
      }
      toast({ title: 'Password updated', description: 'Sign in with your new password' })
      setTab('login')
      setLoginEmail(forgotEmail)
      setLoginPassword('')
      setLoginOtp('')
      setLoginOtpStep(false)
      setForgotEmail('')
      setResetOtp('')
      setNewPassword('')
      setNewPassword2('')
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  // ------------------------------------------------------------ shared OTP input block

  const otpField = (
    id: string,
    value: string,
    onChange: (v: string) => void,
  ) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Email verification code</Label>
      <div className="relative">
        <ShieldCheck className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-teal-600" />
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="6-digit code"
          className="ps-9 tracking-[0.4em] font-bold text-base"
          value={value}
          onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
          required
        />
      </div>
    </div>
  )

  const resendButton = (onResend: () => void) => (
    <button
      type="button"
      disabled={cooldown.left > 0 || loading}
      onClick={onResend}
      className="text-xs font-bold text-teal-700 hover:text-teal-900 disabled:text-slate-400"
    >
      {cooldown.left > 0 ? `Resend code in ${cooldown.left}s` : 'Resend code'}
    </button>
  )

  return (
    <div className="min-h-screen grid lg:grid-cols-[1fr_1.1fr]">
      {/* Brand panel */}
      <div className="relative hidden lg:flex flex-col justify-between bg-teal-900 p-10 overflow-hidden">
        <div className="absolute inset-0 ecg-paper-dark opacity-70" aria-hidden="true" />
        <div className="relative">
          <button onClick={onBack} className="inline-flex items-center gap-2 text-teal-200 hover:text-white transition-colors text-sm font-bold">
            <ArrowLeft className="h-4 w-4" />
            Back to home
          </button>
        </div>
        <div className="relative space-y-6">
          <AiecgLogo size={64} />
          <h1 className="text-3xl font-extrabold text-white leading-snug">
            Join the network of doctors
            <br />
            who read the heart faster
          </h1>
          <p className="text-teal-100/90 leading-relaxed max-w-md">
            One account for your hospital gives your team ECG case uploads, structured AI
            readings, professional downloadable reports — and a consultant chat to discuss every
            case.
          </p>
          <EcgLine className="h-20 max-w-lg" color="#5eead4" />
        </div>
        <div className="relative text-xs text-teal-200/70">
          © 2026 AIECG — a decision-support tool for the treating physician
        </div>
      </div>

      {/* Login/register form */}
      <div className="flex items-center justify-center p-4 sm:p-8 bg-slate-50">
        <div className="w-full max-w-md">
          <div className="lg:hidden flex items-center justify-between mb-6">
            <div className="flex items-center gap-2.5">
              <AiecgLogo size={36} />
              <span className="text-lg font-extrabold text-teal-900">AIECG</span>
            </div>
            <button onClick={onBack} className="text-sm font-bold text-slate-500 hover:text-teal-700 inline-flex items-center gap-1.5">
              <ArrowLeft className="h-4 w-4" />
              Home
            </button>
          </div>

          <Card className="shadow-xl shadow-slate-900/5 border-slate-200">
            <CardHeader className="text-center pb-2">
              <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-teal-50 border border-teal-100">
                <HeartPulse className="h-6 w-6 text-teal-700" />
              </div>
              <CardTitle className="text-xl font-extrabold text-slate-900">
                {tab === 'login' ? (loginOtpStep ? 'Enter verification code' : 'Sign In')
                  : tab === 'register' ? (regOtpStep ? 'Verify your email' : 'New Hospital Account')
                  : 'Reset password'}
              </CardTitle>
              <CardDescription>
                {tab === 'login'
                  ? loginOtpStep
                    ? `We sent a 6-digit code to ${loginEmail}`
                    : 'Enter your account details to continue to the dashboard'
                  : tab === 'register'
                  ? regOtpStep
                    ? `Enter the 6-digit code sent to ${regEmail}`
                    : 'Create an account for your hospital or medical center in a minute'
                  : 'Enter your email and the reset code we sent you'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {tab === 'forgot' ? (
                /* ---------- forgot / reset ---------- */
                <form className="space-y-4" onSubmit={submitReset}>
                  <div className="space-y-1.5">
                    <Label htmlFor="forgot-email">Email</Label>
                    <div className="relative">
                      <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <Input
                        id="forgot-email"
                        type="email"
                        placeholder="doctor@hospital.com"
                        className="ps-9"
                        value={forgotEmail}
                        onChange={(e) => setForgotEmail(e.target.value)}
                        required
                      />
                    </div>
                  </div>
                  {otpField('reset-otp', resetOtp, setResetOtp)}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="new-password">New password</Label>
                      <Input
                        id="new-password"
                        type="password"
                        placeholder="At least 8 characters"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        required
                        minLength={8}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="new-password2">Confirm</Label>
                      <Input
                        id="new-password2"
                        type="password"
                        placeholder="••••••••"
                        value={newPassword2}
                        onChange={(e) => setNewPassword2(e.target.value)}
                        required
                        minLength={8}
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    {resendButton(() => submitForgot())}
                    <button type="button" onClick={() => setTab('login')} className="text-xs font-bold text-slate-500 hover:text-teal-700">
                      Back to sign in
                    </button>
                  </div>
                  <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                    {loading ? 'Updating…' : 'Set new password'}
                  </Button>
                  <p className="text-xs text-slate-500 text-center">
                    First time here? Send the code first — it works as one flow: enter your email, receive the code, set the new password.
                  </p>
                </form>
              ) : (
                <Tabs value={tab} onValueChange={(v) => { setTab(v as 'login' | 'register'); setLoginOtpStep(false); setLoginOtp(''); setRegOtpStep(false); setRegOtp('') }}>
                  <TabsList className="grid w-full grid-cols-2 mb-5">
                    <TabsTrigger value="login" className="font-bold">Sign In</TabsTrigger>
                    <TabsTrigger value="register" className="font-bold">Register</TabsTrigger>
                  </TabsList>

                  {/* ---------- login ---------- */}
                  <TabsContent value="login">
                    <form className="space-y-4" onSubmit={submitLogin}>
                      {!loginOtpStep && (
                        <>
                          <div className="space-y-1.5">
                            <Label htmlFor="login-email">Email</Label>
                            <div className="relative">
                              <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                              <Input
                                id="login-email"
                                type="email"
                                placeholder="doctor@hospital.com"
                                className="ps-9"
                                value={loginEmail}
                                onChange={(e) => setLoginEmail(e.target.value)}
                                required
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <Label htmlFor="login-password">Password</Label>
                              <button
                                type="button"
                                onClick={() => { setTab('forgot'); setForgotEmail(loginEmail) }}
                                className="text-xs font-bold text-teal-700 hover:text-teal-900"
                              >
                                Forgot password?
                              </button>
                            </div>
                            <div className="relative">
                              <Lock className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                              <Input
                                id="login-password"
                                type="password"
                                placeholder="••••••••"
                                className="ps-9"
                                value={loginPassword}
                                onChange={(e) => setLoginPassword(e.target.value)}
                                required
                              />
                            </div>
                          </div>
                        </>
                      )}
                      {loginOtpStep && otpField('login-otp', loginOtp, setLoginOtp)}
                      <div className="flex items-center justify-between">
                        {loginOtpStep ? resendButton(resendLoginOtp) : <span />}
                        {loginOtpStep && (
                          <button type="button" onClick={() => { setLoginOtpStep(false); setLoginOtp('') }} className="text-xs font-bold text-slate-500 hover:text-teal-700">
                            Change account
                          </button>
                        )}
                      </div>
                      <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                        {loading ? 'Verifying…' : loginOtpStep ? 'Verify & sign in' : 'Sign in to dashboard'}
                      </Button>
                    </form>
                  </TabsContent>

                  {/* ---------- register ---------- */}
                  <TabsContent value="register">
                    <form className="space-y-4" onSubmit={submitRegister}>
                      {!regOtpStep && (
                        <>
                          <div className="space-y-1.5">
                            <Label htmlFor="reg-doctor">Physician name</Label>
                            <div className="relative">
                              <UserRound className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                              <Input
                                id="reg-doctor"
                                placeholder="Dr. John Smith"
                                className="ps-9"
                                value={doctorName}
                                onChange={(e) => setDoctorName(e.target.value)}
                                required
                                minLength={2}
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="reg-hospital">Hospital / center name</Label>
                            <div className="relative">
                              <Building2 className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                              <Input
                                id="reg-hospital"
                                placeholder="King Faisal Specialist Hospital"
                                className="ps-9"
                                value={hospitalName}
                                onChange={(e) => setHospitalName(e.target.value)}
                                required
                                minLength={2}
                              />
                            </div>
                          </div>
                          <div className="space-y-1.5">
                            <Label>Specialty (optional)</Label>
                            <Select value={specialty} onValueChange={setSpecialty}>
                              <SelectTrigger className="w-full">
                                <div className="flex items-center gap-2 text-muted-foreground">
                                  <Stethoscope className="h-4 w-4" />
                                  <SelectValue placeholder="Choose your specialty" />
                                </div>
                              </SelectTrigger>
                              <SelectContent>
                                {SPECIALTIES.map((s) => (
                                  <SelectItem key={s} value={s}>{s}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="reg-email">Work email</Label>
                            <div className="relative">
                              <Mail className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                              <Input
                                id="reg-email"
                                type="email"
                                placeholder="doctor@hospital.com"
                                className="ps-9"
                                value={regEmail}
                                onChange={(e) => setRegEmail(e.target.value)}
                                required
                              />
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div className="space-y-1.5">
                              <Label htmlFor="reg-password">Password</Label>
                              <Input
                                id="reg-password"
                                type="password"
                                placeholder="At least 8 characters"
                                className="ps-3"
                                value={regPassword}
                                onChange={(e) => setRegPassword(e.target.value)}
                                required
                                minLength={8}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="reg-password2">Confirm password</Label>
                              <Input
                                id="reg-password2"
                                type="password"
                                placeholder="••••••••"
                                className="ps-3"
                                value={regPassword2}
                                onChange={(e) => setRegPassword2(e.target.value)}
                                required
                                minLength={8}
                              />
                            </div>
                          </div>
                        </>
                      )}
                      {regOtpStep && otpField('reg-otp', regOtp, setRegOtp)}
                      <div className="flex items-center justify-between">
                        {regOtpStep ? resendButton(resendRegisterOtp) : <span />}
                        {regOtpStep && (
                          <button type="button" onClick={() => { setRegOtpStep(false); setRegOtp('') }} className="text-xs font-bold text-slate-500 hover:text-teal-700">
                            Edit details
                          </button>
                        )}
                      </div>
                      <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                        {loading
                          ? 'Working…'
                          : regOtpStep
                          ? 'Verify & create account'
                          : 'Send code & continue'}
                      </Button>
                    </form>
                  </TabsContent>
                </Tabs>
              )}
            </CardContent>
          </Card>

          <p className="mt-5 text-center text-xs text-slate-500 leading-relaxed px-6">
            By creating an account you acknowledge that AIECG reports are decision-support tools
            for the treating physician and do not replace direct clinical evaluation.
          </p>
        </div>
      </div>
    </div>
  )
}
