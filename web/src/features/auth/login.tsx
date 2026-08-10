import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const login = useMutation(
    api.auth.login.mutationOptions({
      onSuccess: (user) => {
        queryClient.setQueryData(api.auth.me.queryKey(), user);
        void router.navigate({ to: "/library" });
      },
    }),
  );

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    login.mutate({ email, password });
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-8">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <div className="mb-1 flex items-center gap-2.5">
            <div className="flex size-7 flex-none items-center justify-center rounded-md bg-primary font-display text-[15px] font-bold text-primary-foreground">
              B
            </div>
            <span className="font-display text-[17px] font-medium tracking-tight text-foreground">
              Breadcrumb<span className="text-primary">.</span>
            </span>
          </div>
          <CardTitle>{t("auth:signIn")}</CardTitle>
          <CardDescription>{t("auth:tagline")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="flex flex-col gap-5">
            <FieldGroup className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="email">{t("auth:email")}</FieldLabel>
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="password">{t("auth:password")}</FieldLabel>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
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

            <Button type="submit" className="w-full" disabled={login.isPending}>
              {login.isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {t("auth:signIn")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
