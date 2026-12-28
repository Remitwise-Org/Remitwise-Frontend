'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { AlertCircle, CheckCircle2 } from 'lucide-react'
import { useFormContext, type FieldPath, type FieldValues } from 'react-hook-form'
import { toast } from 'sonner'

import { AuthShell } from '@/components/auth/auth-shell'
import { FormInput } from '@/components/form/FormInput'
import { FormWrapper } from '@/components/form/FormWrapper'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { readApiError } from '@/lib/auth/client-response'
import {
  ResetPasswordConfirmSchema,
  ResetPasswordRequestSchema,
  type ResetPasswordConfirmDto,
  type ResetPasswordRequestDto,
} from '@/lib/validations/auth'

const REQUEST_DEFAULT_VALUES: ResetPasswordRequestDto = {
  email: '',
}

function FieldErrorSync<TFieldValues extends FieldValues>({
  fieldErrors,
}: {
  fieldErrors: Record<string, string> | null
}) {
  const { setError } = useFormContext<TFieldValues>()

  useEffect(() => {
    if (!fieldErrors) return
    for (const [field, message] of Object.entries(fieldErrors)) {
      setError(field as FieldPath<TFieldValues>, { type: 'server', message })
    }
  }, [fieldErrors, setError])

  return null
}

function ResetPasswordRequestForm() {
  const [authError, setAuthError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string> | null>(null)
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null)

  async function handleRequestReset(data: ResetPasswordRequestDto) {
    setAuthError(null)
    setFieldErrors(null)

    let res: Response
    try {
      res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: data.email }),
      })
    } catch {
      const message = 'Unable to reach the server. Check your connection and try again.'
      setAuthError(message)
      toast.error(message)
      return
    }

    if (!res.ok) {
      const parsed = await readApiError(
        res,
        'Password reset request failed. Please try again.',
      )
      setAuthError(parsed.error)
      setFieldErrors(parsed.fieldErrors ?? null)
      toast.error(parsed.error)
      return
    }

    let message =
      'If an account exists for that email, a password reset link has been sent.'
    const contentType = res.headers.get('content-type') ?? ''
    if (contentType.toLowerCase().includes('application/json')) {
      try {
        const body = (await res.json()) as { message?: string }
        if (typeof body.message === 'string' && body.message.trim()) {
          message = body.message
        }
      } catch {
        // Keep default confirmation message on malformed JSON body.
      }
    }

    setSubmittedMessage(message)
    toast.success('Reset instructions sent.')
  }

  return (
    <AuthShell
      title="Reset your password"
      description="Enter your email address and we’ll send you a reset link."
      footer={
        <p>
          Remembered your password?{' '}
          <Link href="/auth/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      {submittedMessage && (
        <Alert role="status" aria-live="polite" className="mb-4">
          <CheckCircle2 className="size-4" aria-hidden="true" />
          <AlertTitle>Check your email</AlertTitle>
          <AlertDescription>{submittedMessage}</AlertDescription>
        </Alert>
      )}

      {authError && (
        <Alert variant="destructive" role="alert" aria-live="assertive" className="mb-4">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertTitle>Request failed</AlertTitle>
          <AlertDescription>{authError}</AlertDescription>
        </Alert>
      )}

      {!submittedMessage && (
        <FormWrapper
          schema={ResetPasswordRequestSchema}
          defaultValues={REQUEST_DEFAULT_VALUES}
          onSubmit={handleRequestReset}
          className="space-y-4"
        >
          {({ formState: { isSubmitting, isValid } }) => (
            <>
              <FieldErrorSync<ResetPasswordRequestDto> fieldErrors={fieldErrors} />

              <FormInput<ResetPasswordRequestDto>
                name="email"
                label="Email"
                type="email"
                placeholder="you@example.com"
                autoComplete="email"
                description="Enter the email associated with your account."
                disabled={isSubmitting}
              />

              <Button type="submit" className="w-full" disabled={isSubmitting || !isValid}>
                {isSubmitting ? (
                  <span className="flex items-center gap-2">
                    <Spinner className="size-4" />
                    Sending link…
                  </span>
                ) : (
                  'Send reset link'
                )}
              </Button>
            </>
          )}
        </FormWrapper>
      )}
    </AuthShell>
  )
}

function ResetPasswordConfirmForm({ token }: { token: string }) {
  const router = useRouter()
  const [authError, setAuthError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string> | null>(null)

  const defaultValues: ResetPasswordConfirmDto = {
    token,
    password: '',
    confirmPassword: '',
  }

  async function handleConfirmReset(data: ResetPasswordConfirmDto) {
    setAuthError(null)
    setFieldErrors(null)

    let res: Response
    try {
      res = await fetch('/api/auth/reset-password/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: data.token,
          password: data.password,
        }),
      })
    } catch {
      const message = 'Unable to reach the server. Check your connection and try again.'
      setAuthError(message)
      toast.error(message)
      return
    }

    if (!res.ok) {
      const parsed = await readApiError(res, 'Password reset failed. Please try again.')
      setAuthError(parsed.error)
      setFieldErrors(parsed.fieldErrors ?? null)
      toast.error(parsed.error)
      return
    }

    toast.success('Password reset successfully!')
    router.push('/auth/sign-in')
  }

  return (
    <AuthShell
      title="Set a new password"
      description="Create a fresh password and confirm it below."
      footer={
        <p>
          Need a new link?{' '}
          <Link href="/auth/reset-password" className="font-medium text-primary underline-offset-4 hover:underline">
            Request another
          </Link>
        </p>
      }
    >
      {authError && (
        <Alert variant="destructive" role="alert" aria-live="assertive" className="mb-4">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertTitle>Reset failed</AlertTitle>
          <AlertDescription>{authError}</AlertDescription>
        </Alert>
      )}

      <FormWrapper
        schema={ResetPasswordConfirmSchema}
        defaultValues={defaultValues}
        onSubmit={handleConfirmReset}
        className="space-y-4"
      >
        {({ formState: { isSubmitting, isValid } }) => (
          <>
            <FieldErrorSync<ResetPasswordConfirmDto> fieldErrors={fieldErrors} />

            <FormInput<ResetPasswordConfirmDto>
              name="password"
              label="New password"
              type="password"
              placeholder="Enter a new password"
              autoComplete="new-password"
              description="Use at least 8 characters with an uppercase letter and a number."
              disabled={isSubmitting}
            />

            <FormInput<ResetPasswordConfirmDto>
              name="confirmPassword"
              label="Confirm new password"
              type="password"
              placeholder="Repeat your new password"
              autoComplete="new-password"
              disabled={isSubmitting}
            />

            <div className="rounded-lg border border-border/60 bg-muted/30 p-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">Password rules</p>
              <ul className="mt-2 space-y-1">
                <li>• At least 8 characters</li>
                <li>• Includes an uppercase letter</li>
                <li>• Includes a number</li>
                <li>• Must match the confirmation field</li>
              </ul>
            </div>

            <Button type="submit" className="w-full" disabled={isSubmitting || !isValid}>
              {isSubmitting ? (
                <span className="flex items-center gap-2">
                  <Spinner className="size-4" />
                  Resetting password…
                </span>
              ) : (
                'Reset password'
              )}
            </Button>
          </>
        )}
      </FormWrapper>
    </AuthShell>
  )
}

function ResetPasswordContent() {
  const searchParams = useSearchParams()
  const token = searchParams.get('token')?.trim() ?? ''

  if (token) {
    return <ResetPasswordConfirmForm token={token} />
  }

  return <ResetPasswordRequestForm />
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetPasswordContent />
    </Suspense>
  )
}
