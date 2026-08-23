import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFormStatus } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AlertCircle, LoaderCircle } from "lucide-react";

import { api } from "@/trpc/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/shared/components/ui/alert";
import { Button } from "@/shared/components/ui/button";
import { Wordmark } from "@/shared/components/logo";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";

/** Sign-in screen (raz.9 backend is live; no registration — admins create
 * users, T10). On success we seed the auth.me cache and land on the
 * library route. */
export function LoginPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const login = useMutation(
    api.auth.login.mutationOptions({
      onSuccess: (user) => {
        queryClient.setQueryData(api.auth.me.queryKey(), user);
        void router.navigate({ to: "/library" });
      },
    }),
  );

  const submit = async (formData: FormData) => {
    const email = formData.get("email");
    const password = formData.get("password");
    if (typeof email !== "string" || typeof password !== "string") return;

    try {
      await login.mutateAsync({ email, password });
    } catch {
      // The mutation error is rendered below; resolve the action after it is
      // recorded instead of surfacing an unhandled action rejection.
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-8">
      <title>{t("auth:signIn")}</title>
      <Card className="w-full max-w-sm">
        <CardHeader>
          <Wordmark className="mb-1 flex items-center gap-2.5 text-foreground" />
          <CardTitle>{t("auth:signIn")}</CardTitle>
          <CardDescription>{t("auth:tagline")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={submit} className="flex flex-col gap-5">
            <FieldGroup className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="email">{t("auth:email")}</FieldLabel>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="password">{t("auth:password")}</FieldLabel>
                <Input
                  id="password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </Field>
            </FieldGroup>

            {login.error ? (
              <Alert variant="destructive">
                <AlertCircle data-icon="inline-start" />
                <AlertTitle>{t("auth:errorTitle")}</AlertTitle>
                <AlertDescription>{login.error.message}</AlertDescription>
              </Alert>
            ) : null}

            <LoginSubmitButton label={t("auth:signIn")} />
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

function LoginSubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" />
      ) : null}
      {label}
    </Button>
  );
}
