'use client'

import { useState } from 'react'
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
import { ArrowLeft, Building2, HeartPulse, Lock, Mail, ShieldCheck, Stethoscope, UserRound } from 'lucide-react'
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

/** Suggested security questions (the doctor may also type their own). */
const RESET_QUESTIONS = [
  'What is your mother\'s maiden name?',
  'What was the name of your first pet?',
  'In which city was your first hospital job?',
  'What was your medical school class year?',
]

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

  // ---- register state ----
  const [doctorName, setDoctorName] = useState('')
  const [hospitalName, setHospitalName] = useState('')
  const [specialty, setSpecialty] = useState<string>('')
  const [regEmail, setRegEmail] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regPassword2, setRegPassword2] = useState('')
  const [resetQuestion, setResetQuestion] = useState(RESET_QUESTIONS[0])
  const [resetAnswer, setResetAnswer] = useState('')

  // ---- forgot/reset state ----
  const [forgotEmail, setForgotEmail] = useState('')
  const [forgotQuestion, setForgotQuestion] = useState<string | null>(null)
  const [forgotAnswer, setForgotAnswer] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newPassword2, setNewPassword2] = useState('')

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
      const { res, data } = await api('/api/auth/login', {
        email: loginEmail,
        password: loginPassword,
      })
      if (!res.ok) {
        toast({ title: 'Sign-in failed', description: String(data.error || 'Check your details'), variant: 'destructive' })
        return
      }
      onAuthed(data.user as AuthUser)
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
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
    if (!resetAnswer.trim()) {
      toast({ title: 'Security answer required', description: 'You will need it to recover your password', variant: 'destructive' })
      return
    }
    setLoading(true)
    try {
      const { res, data } = await api('/api/auth/register', {
        doctorName,
        hospitalName,
        specialty: specialty || '',
        email: regEmail,
        password: regPassword,
        resetQuestion,
        resetAnswer,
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

  // ------------------------------------------------------------ forgot / reset

  async function loadResetQuestion(e?: React.FormEvent) {
    e?.preventDefault()
    setLoading(true)
    try {
      const res = await fetch(`/api/auth/reset-password?email=${encodeURIComponent(forgotEmail)}`)
      const data = (await res.json().catch(() => ({}))) as { question?: string | null }
      if (data.question) {
        setForgotQuestion(data.question)
      } else {
        // generic: never reveal whether the email is registered
        setForgotQuestion('')
        toast({
          title: 'No security question found',
          description: 'If this account exists, it was created before security questions were added. Contact the site administrator to recover it.',
        })
      }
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
        answer: forgotAnswer,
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
      setForgotEmail('')
      setForgotQuestion(null)
      setForgotAnswer('')
      setNewPassword('')
      setNewPassword2('')
    } catch {
      toast({ title: 'Network error', description: 'Could not reach the server', variant: 'destructive' })
    } finally {
      setLoading(false)
    }
  }

  // ------------------------------------------------------------ security-question block (register)

  const resetQuestionField = (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="reg-question">Security question</Label>
        <Select value={resetQuestion} onValueChange={setResetQuestion}>
          <SelectTrigger id="reg-question" className="w-full">
            <div className="flex items-center gap-2 text-muted-foreground">
              <ShieldCheck className="h-4 w-4" />
              <SelectValue placeholder="Choose a security question" />
            </div>
          </SelectTrigger>
          <SelectContent>
            {RESET_QUESTIONS.map((q) => (
              <SelectItem key={q} value={q}>{q}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="reg-answer">Your answer</Label>
        <Input
          id="reg-answer"
          placeholder="Remember this — it recovers your password"
          value={resetAnswer}
          onChange={(e) => setResetAnswer(e.target.value)}
          required
          minLength={2}
          maxLength={120}
        />
      </div>
    </>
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
                {tab === 'login' ? 'Sign In'
                  : tab === 'register' ? 'New Hospital Account'
                  : 'Reset password'}
              </CardTitle>
              <CardDescription>
                {tab === 'login'
                  ? 'Enter your account details to continue to the dashboard'
                  : tab === 'register'
                  ? 'Create an account for your hospital or medical center in a minute'
                  : 'Answer your security question to set a new password'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {tab === 'forgot' ? (
                /* ---------- forgot / reset (security question) ---------- */
                forgotQuestion ? (
                  <form className="space-y-4" onSubmit={submitReset}>
                    <div className="space-y-1.5">
                      <Label>Security question</Label>
                      <p className="text-sm font-medium text-slate-700 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2.5 leading-relaxed">
                        {forgotQuestion}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="forgot-answer">Your answer</Label>
                      <Input
                        id="forgot-answer"
                        placeholder="Type your answer exactly as you set it"
                        value={forgotAnswer}
                        onChange={(e) => setForgotAnswer(e.target.value)}
                        required
                        minLength={2}
                        maxLength={120}
                      />
                    </div>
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
                      <span />
                      <button type="button" onClick={() => { setTab('login'); setForgotQuestion(null) }} className="text-xs font-bold text-slate-500 hover:text-teal-700">
                        Back to sign in
                      </button>
                    </div>
                    <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                      {loading ? 'Updating…' : 'Set new password'}
                    </Button>
                  </form>
                ) : (
                  <form className="space-y-4" onSubmit={loadResetQuestion}>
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
                    <div className="flex items-center justify-between">
                      <span />
                      <button type="button" onClick={() => setTab('login')} className="text-xs font-bold text-slate-500 hover:text-teal-700">
                        Back to sign in
                      </button>
                    </div>
                    <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                      {loading ? 'Checking…' : 'Continue'}
                    </Button>
                    <p className="text-xs text-slate-500 text-center">
                      Your security question appears next. If this account predates security questions, contact the site administrator to recover it.
                    </p>
                  </form>
                )
              ) : (
                <Tabs value={tab} onValueChange={(v) => { setTab(v as 'login' | 'register'); setForgotQuestion(null) }}>
                  <TabsList className="grid w-full grid-cols-2 mb-5">
                    <TabsTrigger value="login" className="font-bold">Sign In</TabsTrigger>
                    <TabsTrigger value="register" className="font-bold">Register</TabsTrigger>
                  </TabsList>

                  {/* ---------- login ---------- */}
                  <TabsContent value="login">
                    <form className="space-y-4" onSubmit={submitLogin}>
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
                      <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                        {loading ? 'Signing in…' : 'Sign in to dashboard'}
                      </Button>
                    </form>
                  </TabsContent>

                  {/* ---------- register ---------- */}
                  <TabsContent value="register">
                    <form className="space-y-4" onSubmit={submitRegister}>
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
                      {resetQuestionField}
                      <Button type="submit" disabled={loading} className="w-full h-11 font-bold bg-teal-700 hover:bg-teal-800">
                        {loading ? 'Working…' : 'Create account'}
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
