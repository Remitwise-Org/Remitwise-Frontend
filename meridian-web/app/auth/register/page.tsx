'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AlertCircle } from 'lucide-react'
import { useFormContext, type FieldPath, type FieldValues } from 'react-hook-form'
import { toast } from 'sonner'

import { AuthShell } from '@/components/auth/auth-shell'
import { FormInput } from '@/components/form/FormInput'
import { FormWrapper } from '@/components/form/FormWrapper'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { readApiError } from '@/lib/auth/client-response'
import { RegisterSchema, type RegisterDto } from '@/lib/validations/auth'

const DEFAULT_VALUES: RegisterDto = {
  email: '',
  password: '',
  confirmPassword: '',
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

export default function RegisterPage() {
  const router = useRouter()
  const [authError, setAuthError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string> | null>(null)

  async function handleRegister(data: RegisterDto) {
    setAuthError(null)
    setFieldErrors(null)

    let res: Response
    try {
      res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: data.email,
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
      const parsed = await readApiError(res, 'Registration failed. Please try again.')
      setAuthError(parsed.error)
      setFieldErrors(parsed.fieldErrors ?? null)
      toast.error(parsed.error)
      return
    }

    toast.success('Account created successfully!')
    router.push('/auth/sign-in')
  }

  return (
    <AuthShell
      title="Create an account"
      description="Join Meridians Verse with a few details and a strong password."
      footer={
        <p>
          Already have an account?{' '}
          <Link href="/auth/sign-in" className="font-medium text-primary underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      {authError && (
        <Alert variant="destructive" role="alert" aria-live="assertive" className="mb-4">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertTitle>Registration failed</AlertTitle>
          <AlertDescription>{authError}</AlertDescription>
        </Alert>
      )}

      <FormWrapper
        schema={RegisterSchema}
        defaultValues={DEFAULT_VALUES}
        onSubmit={handleRegister}
        className="space-y-4"
      >
        {({ formState: { isSubmitting, isValid } }) => (
          <>
            <FieldErrorSync<RegisterDto> fieldErrors={fieldErrors} />

            <FormInput<RegisterDto>
              name="email"
              label="Email"
              type="email"
              placeholder="you@example.com"
              autoComplete="email"
              description="We’ll use this to sign you in and send updates."
            />

            <FormInput<RegisterDto>
              name="password"
              label="Password"
              type="password"
              placeholder="Create a password"
              autoComplete="new-password"
              description="Use at least 8 characters with an uppercase letter and a number."
            />

            <FormInput<RegisterDto>
              name="confirmPassword"
              label="Confirm password"
              type="password"
              placeholder="Repeat your password"
              autoComplete="new-password"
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
                  Creating account…
                </span>
              ) : (
                'Create account'
              )}
            </Button>
          </>
        )}
      </FormWrapper>
    </AuthShell>
  )
}
