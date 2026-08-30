import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFormStatus } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  ArrowRight,
  KeyRound,
  LoaderCircle,
  Mail,
  ShieldCheck,
} from "lucide-react";
import {
  SiAuthelia,
  SiAuthentik,
  SiKeycloak,
  SiOpenid,
  type IconType,
} from "@icons-pack/react-simple-icons";

import { api } from "@/trpc/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/shared/components/ui/alert";
import { Button, buttonVariants } from "@/shared/components/ui/button";
import { LogoMark } from "@/shared/components/logo";
import { Card, CardContent } from "@/shared/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/shared/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/shared/components/ui/input-group";

/** Sign-in screen (raz.9 backend is live; no registration — admins create
 * users, T10). On success we seed the auth.me cache and land on the
 * library route.
 *
 * Two states, picked by the instance's own config (auth.oidcConfig, which
 * the route prefetches so neither form ever flashes): the credential form
 * with the provider as a second option, or — when the operator set
 * PASSWORD_LOGIN_ENABLED=false — the provider alone. */
export function LoginPage({ oidcFailed = false }: { oidcFailed?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const queryClient = useQueryClient();
  const oidcConfig = useQuery(api.auth.oidcConfig.queryOptions());
  const login = useMutation(
    api.auth.login.mutationOptions({
      onSuccess: (user) => {
        queryClient.setQueryData(api.auth.me.queryKey(), user);
        void router.navigate({ to: "/library" });
      },
    }),
  );

  const loginError =
    login.error?.data?.appCode === "UNAUTHORIZED"
      ? t("auth:invalidCredentials")
      : login.error?.message;
  const oidcError = loginError ?? (oidcFailed ? t("auth:oidcError") : null);
  const oidcProvider = resolveOidcProvider(oidcConfig.data?.providerName);
  // The API refuses to boot with passwords off and no provider configured,
  // so this state always has a way in.
  const oidcOnly = oidcConfig.data?.passwordLoginEnabled === false;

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

  const errorAlert = oidcError ? (
    <Alert variant="destructive">
      <AlertCircle data-icon="inline-start" />
      <AlertTitle>{t("auth:errorTitle")}</AlertTitle>
      <AlertDescription>{oidcError}</AlertDescription>
    </Alert>
  ) : null;

  return (
    <div className="relative flex min-h-dvh items-center justify-center bg-background px-5 py-10">
      <title>{t("auth:signIn")}</title>
      {/* Same grain wash the library cards carry (--texture-grain at half
          strength) — it keeps the empty canvas behind the card from reading
          as flat black. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[image:var(--texture-grain)] opacity-60 [background-size:var(--texture-grain-size)]"
      />

      <div className="relative flex w-full max-w-[420px] flex-col gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="flex size-12 items-center justify-center rounded-[14px] bg-primary text-primary-foreground">
            <LogoMark className="size-[34px]" />
          </div>
          <div className="flex flex-col items-center gap-1">
            <div className="font-display text-2xl leading-[1.1] font-medium tracking-tight text-(--text-strong)">
              Breadcrumb<span className="text-primary">.</span>
            </div>
            <div className="text-sm text-(--text-muted)">
              {t("auth:tagline")}
            </div>
          </div>
        </div>

        <Card className="[--card-spacing:--spacing(6)]">
          <CardContent>
            {oidcOnly ? (
              <div className="flex flex-col gap-5">
                <div className="flex flex-col gap-1">
                  <h1 className="font-display text-2xl leading-tight font-medium tracking-tight text-(--text-strong)">
                    {t("auth:oidcOnlyTitle")}
                  </h1>
                  <p className="text-sm leading-sm text-(--text-muted)">
                    {t("auth:oidcOnlyDescription", {
                      provider: oidcProvider.label,
                    })}
                  </p>
                </div>

                {errorAlert}

                <OidcButton provider={oidcProvider} variant="default" />

                <div className="flex items-start gap-3 rounded-lg bg-primary/10 px-3.5 py-3">
                  <ShieldCheck className="mt-px size-4 shrink-0 text-primary" />
                  <p className="text-sm leading-sm text-(--text-muted)">
                    <span className="font-medium text-(--text-strong)">
                      {t("auth:passwordLoginDisabled")}
                    </span>{" "}
                    {t("auth:passwordLoginDisabledDetail", {
                      provider: oidcProvider.label,
                    })}
                  </p>
                </div>
              </div>
            ) : (
              <form action={submit} className="flex flex-col gap-5">
                <div className="flex flex-col gap-1">
                  <h1 className="font-display text-2xl leading-tight font-medium tracking-tight text-(--text-strong)">
                    {t("auth:welcome")}
                  </h1>
                  <p className="text-sm leading-sm text-(--text-muted)">
                    {t("auth:welcomeDescription")}
                  </p>
                </div>

                <FieldGroup className="gap-4">
                  <Field>
                    <FieldLabel htmlFor="email">{t("auth:email")}</FieldLabel>
                    <InputGroup className="h-[42px]">
                      <InputGroupAddon>
                        <Mail />
                      </InputGroupAddon>
                      <InputGroupInput
                        id="email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        placeholder="you@example.com"
                        required
                      />
                    </InputGroup>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="password">
                      {t("auth:password")}
                    </FieldLabel>
                    <InputGroup className="h-[42px]">
                      <InputGroupAddon>
                        <KeyRound />
                      </InputGroupAddon>
                      <InputGroupInput
                        id="password"
                        name="password"
                        type="password"
                        autoComplete="current-password"
                        placeholder="••••••••••"
                        required
                      />
                    </InputGroup>
                  </Field>
                </FieldGroup>

                {errorAlert}

                <LoginSubmitButton label={t("auth:signIn")} />

                {oidcConfig.data?.enabled ? (
                  <>
                    <div className="flex items-center gap-3">
                      <div className="h-px flex-1 bg-border" />
                      <span className="type-eyebrow">{t("auth:or")}</span>
                      <div className="h-px flex-1 bg-border" />
                    </div>
                    <OidcButton provider={oidcProvider} variant="secondary" />
                  </>
                ) : null}
              </form>
            )}
          </CardContent>
        </Card>

        <div className="flex items-center justify-center gap-3 font-mono text-[11px] font-medium text-(--text-subtle)">
          <span>{instanceHost()}</span>
        </div>
      </div>
    </div>
  );
}

/** Hand-off to the provider. Secondary next to a password form, primary when
 * it is the only way in. */
function OidcButton({
  provider,
  variant,
}: {
  provider: OidcProvider;
  variant: "default" | "secondary";
}) {
  const { t } = useTranslation();
  const { Icon } = provider;
  return (
    <a
      href="/auth/oidc/login"
      className={buttonVariants({
        variant,
        size: "lg",
        className: "w-full",
      })}
    >
      {/* currentColor, not the brand hex: the mark sits on the mint primary
          button in the OIDC-only state, where its own colour would not
          carry enough contrast. aria-hidden drops the icon's built-in
          <title> from the accessible name, which would otherwise read
          "AutheliaContinue with Authelia". */}
      <Icon data-icon="inline-start" aria-hidden />
      {t("auth:continueWith", { provider: provider.label })}
    </a>
  );
}

/** The host this app is served from — a self-hosted instance marker, so a
 * user with tabs on two deployments can tell which one is asking. */
function instanceHost(): string {
  return typeof window === "undefined" ? "" : window.location.host;
}

interface OidcProvider {
  label: string;
  Icon: IconType;
}

/** Providers we can name and badge from OIDC_PROVIDER_NAME. Pocket ID and
 * Zitadel have no Simple Icons mark, so they get their proper name and the
 * generic OpenID badge. */
const KNOWN_PROVIDERS: Record<string, OidcProvider> = {
  authelia: { label: "Authelia", Icon: SiAuthelia },
  authentik: { label: "Authentik", Icon: SiAuthentik },
  keycloak: { label: "Keycloak", Icon: SiKeycloak },
  pocketid: { label: "Pocket ID", Icon: SiOpenid },
  zitadel: { label: "Zitadel", Icon: SiOpenid },
};

function resolveOidcProvider(
  providerName: string | null | undefined,
): OidcProvider {
  const name = providerName?.trim();
  if (!name) return { label: "OIDC", Icon: SiOpenid };

  // Operators write the name freely — "Pocket ID", "pocket-id" and
  // "pocketid" are the same provider.
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return KNOWN_PROVIDERS[key] ?? { label: name, Icon: SiOpenid };
}

function LoginSubmitButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" className="w-full" disabled={pending}>
      {pending ? (
        <LoaderCircle data-icon="inline-start" className="animate-spin" />
      ) : null}
      {label}
      {pending ? null : <ArrowRight data-icon="inline-end" />}
    </Button>
  );
}
