'use client';

import { type FormEvent, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Eye, EyeOff, GraduationCap, Lock, ShieldCheck } from 'lucide-react';

interface StudentLoginClientProps {
  readonly notice?: string | null;
}

export default function StudentLoginClient({ notice = null }: StudentLoginClientProps) {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedUser = username.trim();
    if (!trimmedUser || !pin) {
      setErrorMessage('Please enter both your username and 6-digit PIN.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch('/api/auth/student/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: trimmedUser,
          pin,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as { error?: string };

      if (!res.ok) {
        if (res.status === 429) {
          setErrorMessage('Too many sign-in tries right now. Please wait a few minutes and try again.');
        } else if (res.status === 423) {
          setErrorMessage(
            'Your sign-in is paused after several wrong PIN attempts. Ask your parent or guardian to unlock your account or wait 15 minutes.'
          );
        } else if (res.status === 403) {
          setErrorMessage(
            'Your account needs parent or guardian permission before signing in. Please ask your guardian to check your account.'
          );
        } else if (res.status === 503) {
          setErrorMessage('Student sign-in is not ready yet. Please try again later.');
        } else {
          setErrorMessage(payload.error || 'Invalid username or PIN.');
        }
        return;
      }

      router.push('/dashboard');
      router.refresh();
    } catch {
      setErrorMessage('Unable to connect right now. Check your internet connection and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50/60 to-white dark:from-slate-950 dark:to-slate-900 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs">
              <GraduationCap className="w-5 h-5" />
            </div>
            <span className="font-extrabold text-slate-900 dark:text-slate-100 text-lg">
              ExamPortal
            </span>
          </Link>

          <Link
            href="/"
            className="text-sm font-semibold text-slate-600 dark:text-slate-300 hover:text-blue-600"
          >
            Back Home
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-md p-6 sm:p-8 space-y-6">
          <div className="space-y-2 text-center">
            <div className="w-12 h-12 rounded-2xl bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-300 mx-auto flex items-center justify-center">
              <Lock className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-extrabold text-slate-900 dark:text-slate-100">
              Student Sign In
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Use the username and 6-digit PIN given by your parent or guardian.
            </p>
          </div>

          {notice && (
            <div
              role="status"
              className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 px-4 py-3 text-sm text-blue-800 dark:text-blue-200"
            >
              {notice}
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-start space-x-2.5"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="student-username"
                className="block text-sm font-semibold text-slate-700 dark:text-slate-200"
              >
                Student Username
              </label>
              <input
                id="student-username"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. aarav.06"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="student-pin"
                className="block text-sm font-semibold text-slate-700 dark:text-slate-200"
              >
                6-Digit PIN
              </label>
              <div className="relative">
                <input
                  id="student-pin"
                  name="pin"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="current-password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="Enter your PIN"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 pr-10 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPin((v) => !v)}
                  aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                  className="absolute inset-y-0 right-2 flex items-center px-2 text-slate-500 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white font-bold text-sm transition-colors shadow-xs"
            >
              {isSubmitting ? 'Signing In...' : 'Sign In to Dashboard'}
            </button>
          </form>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-center space-x-2 text-xs text-slate-500 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Zero ads • Safe student portal</span>
          </div>
        </div>
      </main>
    </div>
  );
}
