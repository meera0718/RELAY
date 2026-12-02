"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from "motion/react";
import {
  ArrowRight,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
  User,
} from "lucide-react";
import { HoleBackground } from "@/components/animate-ui/backgrounds/hole";
import { CanvasCursor } from "@/components/animate-ui/effects/CanvasCursor";
import { useTheme } from "@/components/ThemeProvider";
import { RelayLogo } from "@/components/dashboard/RelayLogo";
import {
  resetPasswordWithRelayBackend,
  signInWithRelayBackend,
  signUpWithRelayBackend,
} from "@/lib/relayAuth";

type AuthViewMode = "sign-in" | "sign-up" | "forgot-password";

interface SignInFormValues {
  username: string;
  password: string;
  rememberSession: boolean;
}

interface SignInValidationErrors {
  username?: string;
  password?: string;
}

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

const WORKFLOW_PILLARS = [
  {
    title: "Capture",
    description: "Preserve your active workspace and important context.",
    Icon: Camera,
    delay: 0.66,
  },
  {
    title: "Recover",
    description: "Restore interrupted sessions and previous states.",
    Icon: RotateCcw,
    delay: 0.72,
  },
  {
    title: "Continue",
    description: "Move between devices without losing your place.",
    Icon: RefreshCw,
    delay: 0.78,
  },
] as const;

/**
 * Authenticates via RELAY backend POST /api/v1/auth/sign-in without exposing
 * service-role credentials or persisting plaintext passwords.
 */
async function submitLiveSignIn(
  values: SignInFormValues,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await signInWithRelayBackend({
    email: values.username.trim(),
    password: values.password,
    rememberSession: values.rememberSession,
  });
  return result.ok ? { ok: true } : { ok: false, message: result.message };
}

function validateSignInValues(values: SignInFormValues): SignInValidationErrors {
  const errors: SignInValidationErrors = {};
  const trimmedUsername = values.username.trim();

  if (!trimmedUsername) {
    errors.username = "Enter your username or user ID.";
  }

  if (!values.password) {
    errors.password = "Enter your password.";
  }

  return errors;
}

const CARD_INTERACTION_CSS = `
.relay-login-card {
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    border-color 220ms ease,
    box-shadow 220ms ease;
}

.relay-login-card:hover,
.relay-login-card:focus-within {
  border-color: color-mix(in srgb, var(--accent) 46%, var(--border-strong));
  box-shadow:
    var(--shadow-elevated),
    0 22px 54px -18px color-mix(in srgb, var(--accent) 30%, transparent);
}

.relay-login-card:hover {
  transform: translate3d(0, -2px, 0);
}

.relay-btn-sheen {
  position: relative;
  overflow: hidden;
}

.relay-btn-sheen::after {
  content: "";
  position: absolute;
  inset: 0;
  transform: translate3d(-110%, 0, 0);
  background: linear-gradient(
    110deg,
    transparent 20%,
    rgba(255, 255, 255, 0.22) 50%,
    transparent 80%
  );
  transition: transform 480ms cubic-bezier(0.16, 1, 0.3, 1);
  pointer-events: none;
}

.relay-btn-sheen:hover:not(:disabled)::after {
  transform: translate3d(110%, 0, 0);
}

@media (prefers-reduced-motion: reduce) {
  .relay-login-card,
  .relay-btn-sheen::after {
    transition: none;
    transform: none;
  }

  .relay-login-card:hover {
    transform: none;
  }
}
`;

export default function LoginPage() {
  const router = useRouter();
  const { theme, toggleTheme } = useTheme();
  const prefersReducedMotion = useReducedMotion();

  const [viewMode, setViewMode] = useState<AuthViewMode>("sign-in");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [rememberSession, setRememberSession] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<SignInValidationErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isTransitioningDemo, setIsTransitioningDemo] = useState(false);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const navTimerRef = useRef<number | null>(null);

  const usernameId = useId();
  const usernameErrorId = useId();
  const passwordId = useId();
  const passwordErrorId = useId();
  const rememberId = useId();

  useEffect(() => {
    router.prefetch("/");
    return () => {
      if (navTimerRef.current !== null) {
        window.clearTimeout(navTimerRef.current);
      }
    };
  }, [router]);

  const trimmedUsernameValid = username.trim().length > 0 && !fieldErrors.username;
  const passwordReady = password.length > 0 && !fieldErrors.password;

  const handleEnterDemo = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    if (isTransitioningDemo) {
      return;
    }

    setIsTransitioningDemo(true);
    const delayMs = prefersReducedMotion ? 50 : 500;

    navTimerRef.current = window.setTimeout(() => {
      router.push("/");
    }, delayMs);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPreviewNotice(null);

    const validation = validateSignInValues({
      username,
      password,
      rememberSession,
    });
    setFieldErrors(validation);

    if (validation.username) {
      usernameInputRef.current?.focus();
      return;
    }

    if (validation.password) {
      passwordInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await submitLiveSignIn({
        username,
        password,
        rememberSession,
      });
      if (result.ok) {
        setPassword("");
        router.push("/?mode=live");
        return;
      }
      setPreviewNotice(result.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-dvh w-full overflow-x-hidden bg-background text-foreground">
        <style>{CARD_INTERACTION_CSS}</style>

        {/* Layer 1 & Layer 2: Real Animate UI HoleBackground + subtle readability overlay */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
        >
          <HoleBackground
            className="size-full"
            strokeColor="#737373"
            numberOfLines={50}
            numberOfDiscs={50}
            particleRGBColor={[255, 255, 255]}
          />
          {/* Layer 2: Subtle readability veil so tunnel rings, rising particles, and aurora remain visible */}
          <div className="absolute inset-0 bg-background/55 dark:bg-black/15" />
        </div>

        {/* Layer 3: Animated CanvasCursor trails above background and below login UI */}
        <CanvasCursor
          trails={20}
          nodesPerTrail={50}
          friction={0.5}
          dampening={0.25}
          tension={0.98}
          spring={0.4}
          theme={theme}
        />

        {/* Unobtrusive theme switcher preserving ThemeProvider */}
        <div className="fixed right-4 top-4 z-20 sm:right-6 sm:top-5">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            title={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border/90 bg-surface/80 text-foreground-secondary shadow-card backdrop-blur-md transition-all duration-150 hover:border-border-strong hover:bg-surface-hover hover:text-foreground active:scale-95 motion-reduce:transition-none motion-reduce:transform-none sm:h-10 sm:w-10"
          >
            {theme === "dark" ? (
              <Sun size={16} strokeWidth={1.85} aria-hidden="true" />
            ) : (
              <Moon size={16} strokeWidth={1.85} aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Centered Vertical Composition */}
        <motion.main
          animate={{
            opacity: isTransitioningDemo ? 0.25 : 1,
            scale: isTransitioningDemo && !prefersReducedMotion ? 0.985 : 1,
          }}
          transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
          className="relative z-10 mx-auto flex min-h-dvh w-full max-w-4xl flex-col items-center justify-between px-4 py-5 sm:px-6 sm:py-6"
        >
          <div className="my-auto flex w-full flex-col items-center">
            {/* SECTION A: Centered Brand Identity */}
            <motion.header
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.44, delay: 0.06, ease: EASE_OUT_EXPO }}
              className="flex flex-col items-center text-center"
            >
              <RelayLogo size="md" showWordmark />
              <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-[0.2em] text-accent-secondary">
                STATE CONTINUITY PLATFORM
              </p>
            </motion.header>

            {/* SECTION B: Welcome Title & Introduction */}
            <section
              aria-labelledby="login-welcome-heading"
              className="mt-3.5 max-w-xl text-center"
            >
              <motion.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.46, delay: 0.14, ease: EASE_OUT_EXPO }}
              >
                <h1
                  id="login-welcome-heading"
                  className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl"
                >
                  Welcome back.
                </h1>
                <p className="mt-0.5 text-sm font-medium text-foreground-secondary sm:text-base">
                  Your work never loses its place.
                </p>
              </motion.div>

              <motion.p
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.44, delay: 0.22, ease: EASE_OUT_EXPO }}
                className="mx-auto mt-1.5 max-w-[50ch] text-xs leading-relaxed text-muted sm:text-sm"
              >
                Sign in to restore your workspace, recover your sessions, and
                continue exactly where you left off.
              </motion.p>
            </section>

            {/* SECTION C: Centered Login Card */}
            <motion.section
              aria-labelledby="login-card-heading"
              initial={{ opacity: 0, y: 16, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.5, delay: 0.28, ease: EASE_OUT_EXPO }}
              className="mt-4 w-full max-w-[420px]"
            >
              <div
                className="relay-login-card relative overflow-hidden rounded-2xl border border-border/90 bg-surface/85 p-5 shadow-elevated backdrop-blur-md sm:p-6"
              >
                {/* Top accent hairline */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-accent/70 to-transparent"
                />

                <div className="relative z-10">
                  <div className="mb-4 text-center">
                    <h2
                      id="login-card-heading"
                      className="text-lg font-semibold tracking-tight text-foreground"
                    >
                      {viewMode === "sign-in"
                        ? "Sign in to RELAY"
                        : viewMode === "sign-up"
                          ? "Create an account"
                          : "Password recovery"}
                    </h2>
                    <p className="mt-0.5 text-xs text-muted">
                      {viewMode === "sign-in"
                        ? "Access your workspace and restore your workflow."
                        : viewMode === "sign-up"
                          ? "Register via Supabase Auth to enable live sync & recovery."
                          : "Request a Supabase recovery link for your account email."}
                    </p>
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    {viewMode === "sign-in" ? (
                      <motion.form
                        key="sign-in"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                        onSubmit={handleSubmit}
                        noValidate
                        className="space-y-3.5"
                      >
                        {/* Step 6: Username or User ID field */}
                        <motion.div
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.36, delay: 0.36, ease: EASE_OUT_EXPO }}
                          className="group/field space-y-1"
                        >
                          <label
                            htmlFor={usernameId}
                            className="block text-xs font-medium text-foreground-secondary transition-colors duration-150 group-focus-within/field:text-accent motion-reduce:transition-none"
                          >
                            Username or User ID
                          </label>
                          <div className="relative">
                            <User
                              size={15}
                              strokeWidth={1.85}
                              aria-hidden="true"
                              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted transition-all duration-150 group-focus-within/field:scale-110 group-focus-within/field:text-accent motion-reduce:transition-none motion-reduce:transform-none"
                            />
                            <input
                              ref={usernameInputRef}
                              id={usernameId}
                              type="text"
                              name="username"
                              autoComplete="username"
                              autoCapitalize="none"
                              spellCheck={false}
                              value={username}
                              onChange={(event) => {
                                const nextVal = event.target.value;
                                setUsername(nextVal);
                                if (
                                  fieldErrors.username &&
                                  nextVal.trim().length > 0
                                ) {
                                  setFieldErrors((prev) => ({
                                    ...prev,
                                    username: undefined,
                                  }));
                                }
                              }}
                              aria-invalid={Boolean(fieldErrors.username)}
                              aria-describedby={
                                fieldErrors.username ? usernameErrorId : undefined
                              }
                              placeholder="Enter your username or user ID"
                              className={`min-h-11 w-full rounded-lg border bg-background-secondary/90 pl-9 pr-9 text-base text-foreground placeholder:text-muted transition-all duration-150 focus:bg-surface focus:outline-none focus:ring-2 motion-reduce:transition-none md:min-h-10 md:text-sm ${fieldErrors.username
                                ? "border-error focus:border-error focus:ring-error/25"
                                : "border-border-strong focus:border-accent focus:ring-accent/25"
                                }`}
                            />
                            <CheckCircle2
                              size={14}
                              strokeWidth={2}
                              aria-hidden="true"
                              className={`pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-success transition-all duration-150 motion-reduce:transition-none ${trimmedUsernameValid
                                ? "scale-100 opacity-100"
                                : "scale-75 opacity-0"
                                }`}
                            />
                          </div>
                          <AnimatePresence>
                            {fieldErrors.username ? (
                              <motion.p
                                id={usernameErrorId}
                                role="alert"
                                initial={{ opacity: 0, y: -4 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -4 }}
                                transition={{ duration: 0.16 }}
                                className="text-xs text-error"
                              >
                                {fieldErrors.username}
                              </motion.p>
                            ) : null}
                          </AnimatePresence>
                        </motion.div>

                        {/* Step 7: Password field */}
                        <motion.div
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.36, delay: 0.42, ease: EASE_OUT_EXPO }}
                          className="group/field space-y-1"
                        >
                          <label
                            htmlFor={passwordId}
                            className="block text-xs font-medium text-foreground-secondary transition-colors duration-150 group-focus-within/field:text-accent motion-reduce:transition-none"
                          >
                            Password
                          </label>
                          <div className="relative">
                            <Lock
                              size={15}
                              strokeWidth={1.85}
                              aria-hidden="true"
                              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted transition-all duration-150 group-focus-within/field:scale-110 group-focus-within/field:text-accent motion-reduce:transition-none motion-reduce:transform-none"
                            />
                            <input
                              ref={passwordInputRef}
                              id={passwordId}
                              type={showPassword ? "text" : "password"}
                              name="password"
                              autoComplete="current-password"
                              value={password}
                              onChange={(event) => {
                                const nextVal = event.target.value;
                                setPassword(nextVal);
                                if (fieldErrors.password && nextVal.length > 0) {
                                  setFieldErrors((prev) => ({
                                    ...prev,
                                    password: undefined,
                                  }));
                                }
                              }}
                              aria-invalid={Boolean(fieldErrors.password)}
                              aria-describedby={
                                fieldErrors.password ? passwordErrorId : undefined
                              }
                              placeholder="Enter your password"
                              className={`min-h-11 w-full rounded-lg border bg-background-secondary/90 pl-9 pr-11 text-base text-foreground placeholder:text-muted transition-all duration-150 focus:bg-surface focus:outline-none focus:ring-2 motion-reduce:transition-none md:min-h-10 md:text-sm ${fieldErrors.password
                                ? "border-error focus:border-error focus:ring-error/25"
                                : "border-border-strong focus:border-accent focus:ring-accent/25"
                                }`}
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword((visible) => !visible)}
                              aria-label={
                                showPassword ? "Hide password" : "Show password"
                              }
                              aria-pressed={showPassword}
                              className="absolute right-1.5 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted transition-all duration-150 hover:bg-surface-hover hover:text-foreground active:scale-90 motion-reduce:transition-none motion-reduce:transform-none"
                            >
                              <AnimatePresence mode="wait" initial={false}>
                                <motion.span
                                  key={showPassword ? "hide" : "show"}
                                  initial={{ opacity: 0, scale: 0.85 }}
                                  animate={{ opacity: 1, scale: 1 }}
                                  exit={{ opacity: 0, scale: 0.85 }}
                                  transition={{ duration: 0.12 }}
                                  className="inline-flex"
                                >
                                  {showPassword ? (
                                    <EyeOff
                                      size={15}
                                      strokeWidth={1.85}
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Eye
                                      size={15}
                                      strokeWidth={1.85}
                                      aria-hidden="true"
                                    />
                                  )}
                                </motion.span>
                              </AnimatePresence>
                            </button>
                          </div>
                          <AnimatePresence>
                            {fieldErrors.password ? (
                              <motion.p
                                id={passwordErrorId}
                                role="alert"
                                initial={{ opacity: 0, y: -4 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -4 }}
                                transition={{ duration: 0.16 }}
                                className="text-xs text-error"
                              >
                                {fieldErrors.password}
                              </motion.p>
                            ) : passwordReady ? (
                              <motion.p
                                initial={{ opacity: 0, y: -3 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0 }}
                                transition={{ duration: 0.15 }}
                                className="inline-flex items-center gap-1 text-[11px] text-success"
                              >
                                <CheckCircle2
                                  size={11}
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                                <span>Password entered</span>
                              </motion.p>
                            ) : null}
                          </AnimatePresence>
                        </motion.div>

                        {/* Step 8: Remember me + Forgot password */}
                        <motion.div
                          initial={{ opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.34, delay: 0.48, ease: EASE_OUT_EXPO }}
                          className="flex flex-wrap items-center justify-between gap-2 pt-0.5"
                        >
                          <div className="flex items-center gap-2">
                            <input
                              id={rememberId}
                              type="checkbox"
                              checked={rememberSession}
                              onChange={(event) =>
                                setRememberSession(event.target.checked)
                              }
                              className="h-4 w-4 rounded border-border-strong accent-[var(--accent-solid)] transition-transform duration-150 active:scale-90 motion-reduce:transition-none motion-reduce:transform-none"
                            />
                            <label
                              htmlFor={rememberId}
                              className="cursor-pointer text-xs text-foreground-secondary"
                            >
                              Remember me
                            </label>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              setPreviewNotice(null);
                              setViewMode("forgot-password");
                            }}
                            className="inline-flex min-h-8 items-center rounded text-xs font-medium text-accent transition-colors duration-150 hover:underline motion-reduce:transition-none"
                          >
                            Forgot password?
                          </button>
                        </motion.div>

                        <AnimatePresence>
                          {previewNotice ? (
                            <motion.div
                              role="status"
                              aria-live="polite"
                              initial={{ opacity: 0, y: -4 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{ opacity: 0, y: -4 }}
                              transition={{ duration: 0.18 }}
                              className="flex items-start gap-2.5 rounded-xl border border-info/30 bg-info/10 p-2.5 text-xs leading-relaxed text-foreground-secondary"
                            >
                              <Info
                                size={15}
                                strokeWidth={2}
                                aria-hidden="true"
                                className="mt-0.5 shrink-0 text-info"
                              />
                              <p>{previewNotice}</p>
                            </motion.div>
                          ) : null}
                        </AnimatePresence>

                        {/* Step 9: Primary Log In button + Demo & Create Account */}
                        <motion.div
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.36, delay: 0.54, ease: EASE_OUT_EXPO }}
                          className="space-y-2.5 pt-0.5"
                        >
                          <button
                            type="submit"
                            disabled={isSubmitting}
                            aria-busy={isSubmitting}
                            className="relay-btn-sheen inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-semibold text-accent-foreground shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:bg-accent-hover active:translate-y-0 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-65 motion-reduce:transition-none motion-reduce:transform-none md:min-h-10"
                          >
                            {isSubmitting ? (
                              <Loader2
                                size={15}
                                aria-hidden="true"
                                className="animate-spin motion-reduce:animate-none"
                              />
                            ) : (
                              <KeyRound
                                size={15}
                                strokeWidth={1.9}
                                aria-hidden="true"
                              />
                            )}
                            <span>{isSubmitting ? "Checking..." : "Log In"}</span>
                          </button>

                          <div className="flex items-center gap-3 py-0.5">
                            <div aria-hidden="true" className="h-px flex-1 bg-divider" />
                            <span className="text-[10px] uppercase tracking-wider text-muted">
                              or
                            </span>
                            <div aria-hidden="true" className="h-px flex-1 bg-divider" />
                          </div>

                          <Link
                            href="/"
                            onClick={handleEnterDemo}
                            className="group inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-border-strong bg-background-secondary/85 px-4 text-xs font-medium text-foreground transition-all duration-150 hover:border-accent/45 hover:bg-surface-hover active:scale-[0.985] motion-reduce:transition-none motion-reduce:transform-none sm:text-sm md:min-h-10"
                          >
                            <CheckCircle2
                              size={15}
                              strokeWidth={1.9}
                              aria-hidden="true"
                              className="text-success"
                            />
                            <span>Enter Demo Dashboard</span>
                            <ArrowRight
                              size={14}
                              strokeWidth={1.9}
                              aria-hidden="true"
                              className="transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:transform-none"
                            />
                          </Link>

                          <p className="pt-0.5 text-center text-xs text-muted">
                            New to RELAY?{" "}
                            <button
                              type="button"
                              onClick={() => {
                                setPreviewNotice(null);
                                setViewMode("sign-up");
                              }}
                              className="font-medium text-accent transition-colors duration-150 hover:underline motion-reduce:transition-none"
                            >
                              Create an account
                            </button>
                          </p>
                        </motion.div>
                      </motion.form>
                    ) : viewMode === "sign-up" ? (
                      <motion.form
                        key="sign-up"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setPreviewNotice(null);
                          const validation = validateSignInValues({
                            username,
                            password,
                            rememberSession,
                          });
                          setFieldErrors(validation);
                          if (validation.username || validation.password) {
                            return;
                          }
                          if (password.length < 6) {
                            setFieldErrors({
                              password: "Password must be at least 6 characters.",
                            });
                            return;
                          }
                          setIsSubmitting(true);
                          try {
                            const res = await signUpWithRelayBackend({
                              email: username.trim(),
                              password,
                              rememberSession,
                            });
                            setPassword("");
                            if (!res.ok) {
                              setPreviewNotice(res.message);
                              return;
                            }
                            if (!res.requiresEmailConfirmation && res.session) {
                              router.push("/?mode=live");
                              return;
                            }
                            setPreviewNotice(res.message);
                            setViewMode("sign-in");
                          } finally {
                            setIsSubmitting(false);
                          }
                        }}
                        noValidate
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                        className="space-y-3"
                      >
                        <div className="space-y-1">
                          <h2 className="text-sm font-semibold text-foreground">
                            Create your RELAY account
                          </h2>
                          <p className="text-xs text-muted">
                            Registers directly with Supabase Auth (for example{" "}
                            <span className="font-mono text-foreground-secondary">
                              user_4@gmail.com
                            </span>
                            ).
                          </p>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor={usernameId}
                            className="block text-xs font-medium text-foreground-secondary"
                          >
                            Email
                          </label>
                          <input
                            id={usernameId}
                            type="email"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="user_4@gmail.com"
                            className="h-11 w-full rounded-lg border border-border-strong bg-background-secondary/85 px-3 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none md:h-10"
                          />
                          {fieldErrors.username ? (
                            <p className="text-xs text-error">{fieldErrors.username}</p>
                          ) : null}
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor={passwordId}
                            className="block text-xs font-medium text-foreground-secondary"
                          >
                            Password (min 6 characters)
                          </label>
                          <input
                            id={passwordId}
                            type={showPassword ? "text" : "password"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Enter a secure password"
                            className="h-11 w-full rounded-lg border border-border-strong bg-background-secondary/85 px-3 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none md:h-10"
                          />
                          {fieldErrors.password ? (
                            <p className="text-xs text-error">{fieldErrors.password}</p>
                          ) : null}
                        </div>

                        {previewNotice ? (
                          <div
                            role="status"
                            className="rounded-xl border border-info/30 bg-info/10 p-2.5 text-xs text-foreground-secondary"
                          >
                            {previewNotice}
                          </div>
                        ) : null}

                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="relay-btn-sheen inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-semibold text-accent-foreground transition-all hover:bg-accent-hover disabled:opacity-65 md:min-h-10"
                        >
                          {isSubmitting ? "Creating account..." : "Create Account"}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPreviewNotice(null);
                            setViewMode("sign-in");
                          }}
                          className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-border-strong bg-background-secondary px-4 text-sm font-medium text-foreground hover:bg-surface-hover md:min-h-10"
                        >
                          Back to Sign In
                        </button>
                      </motion.form>
                    ) : (
                      <motion.form
                        key="forgot-password"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          setPreviewNotice(null);
                          if (!username.trim()) {
                            setFieldErrors({ username: "Enter your account email." });
                            return;
                          }
                          setIsSubmitting(true);
                          try {
                            const res = await resetPasswordWithRelayBackend({
                              email: username.trim(),
                            });
                            setPreviewNotice(res.message);
                          } finally {
                            setIsSubmitting(false);
                          }
                        }}
                        noValidate
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                        className="space-y-3"
                      >
                        <div className="space-y-1">
                          <h2 className="text-sm font-semibold text-foreground">
                            Reset Password
                          </h2>
                          <p className="text-xs text-muted">
                            Send a Supabase recovery link to your registered email address.
                          </p>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor={usernameId}
                            className="block text-xs font-medium text-foreground-secondary"
                          >
                            Account Email
                          </label>
                          <input
                            id={usernameId}
                            type="email"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="user_4@gmail.com"
                            className="h-11 w-full rounded-lg border border-border-strong bg-background-secondary/85 px-3 text-sm text-foreground placeholder:text-muted focus:border-accent focus:outline-none md:h-10"
                          />
                          {fieldErrors.username ? (
                            <p className="text-xs text-error">{fieldErrors.username}</p>
                          ) : null}
                        </div>

                        {previewNotice ? (
                          <div
                            role="status"
                            className="rounded-xl border border-info/30 bg-info/10 p-2.5 text-xs text-foreground-secondary"
                          >
                            {previewNotice}
                          </div>
                        ) : null}

                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-accent-solid px-4 text-sm font-semibold text-accent-foreground hover:bg-accent-hover disabled:opacity-65 md:min-h-10"
                        >
                          {isSubmitting ? "Sending..." : "Send Password Reset Email"}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setPreviewNotice(null);
                            setViewMode("sign-in");
                          }}
                          className="inline-flex min-h-11 w-full items-center justify-center rounded-lg border border-border-strong bg-background-secondary px-4 text-sm font-medium text-foreground hover:bg-surface-hover md:min-h-10"
                        >
                          Back to Sign In
                        </button>
                      </motion.form>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </motion.section>

            {/* SECTION D: Product Statement Below Login Card */}
            <motion.section
              aria-labelledby="login-product-statement"
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.46, delay: 0.6, ease: EASE_OUT_EXPO }}
              className="mt-5 w-full max-w-3xl text-center"
            >
              <h2
                id="login-product-statement"
                className="text-base font-semibold tracking-tight text-foreground sm:text-lg"
              >
                Your workflow. Always in sync.
              </h2>
              <p className="mx-auto mt-1 max-w-[60ch] text-xs leading-relaxed text-muted">
                RELAY captures your work, protects your progress, and restores your
                workflow when interruptions happen.
              </p>

              <ul className="mt-3 grid grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
                {WORKFLOW_PILLARS.map(({ title, description, Icon, delay }) => (
                  <motion.li
                    key={title}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, delay, ease: EASE_OUT_EXPO }}
                    className="flex items-start gap-2.5 rounded-xl border border-border/75 bg-surface/65 px-3.5 py-2.5 backdrop-blur-sm transition-colors duration-150 hover:border-border-strong motion-reduce:transition-none"
                  >
                    <span
                      aria-hidden="true"
                      className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border bg-background-secondary/90 text-accent"
                    >
                      <Icon size={14} strokeWidth={1.9} />
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-xs font-semibold text-foreground">
                        {title}
                      </h3>
                      <p className="mt-0.5 text-[11px] leading-snug text-muted">
                        {description}
                      </p>
                    </div>
                  </motion.li>
                ))}
              </ul>
            </motion.section>
          </div>

          {/* SECTION E: Subtle Footer */}
          <motion.footer
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.82 }}
            className="mt-4 pt-2 text-center text-[11px] text-muted"
          >
            <span>Built for uninterrupted work.</span>
            <span aria-hidden="true" className="mx-2 text-border-strong">
              ·
            </span>
            <span>© 2026 RELAY</span>
          </motion.footer>
        </motion.main>

        {/* Demo Navigation Transition Overlay */}
        <AnimatePresence>
          {isTransitioningDemo ? (
            <motion.div
              role="status"
              aria-live="polite"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4 backdrop-blur-sm"
            >
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                className="w-full max-w-sm rounded-2xl border border-border bg-surface-elevated p-6 text-center shadow-elevated"
              >
                <div className="mx-auto mb-3 flex justify-center">
                  <RelayLogo size="md" showWordmark />
                </div>
                <p className="text-sm font-semibold text-foreground">
                  Opening RELAY Demo Workspace
                </p>
                <p className="mt-1 text-xs text-muted">
                  Loading local continuity preview — no account session required.
                </p>
                <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-background-secondary">
                  <motion.div
                    initial={{ x: "-100%" }}
                    animate={{ x: "100%" }}
                    transition={{
                      duration: 0.85,
                      repeat: Infinity,
                      ease: "easeInOut",
                    }}
                    className="h-full w-1/2 rounded-full bg-accent-solid"
                  />
                </div>
              </motion.div>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
