"use client";

import { Suspense, useEffect, useId, useState } from "react";
import { navigatePublic } from "@/components/landing/public-navigation";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Check, Loader2 } from "lucide-react";
import { AuthShell } from "@/components/auth/auth-shell";
import { PasswordStrength } from "@/components/auth/password-strength";
import { parseLoginIdentifier, maskIdentifier, type IdentityType } from "@/lib/auth/identifier";
import { projectEntry } from "@/lib/auth/project-entry";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Stepper, type Step } from "@/components/ui/stepper";

const isEmail = (value: string) => parseLoginIdentifier(value)?.type === "email";
const CODE_PATTERN = /^\d{6}$/;

type ErrorField = "email" | "code" | "password" | "confirm" | null;

function RegisterFlow() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const errorId = useId();
  const isProjectEntry = searchParams.get("intent") === projectEntry.intent;
  const loginHref = isProjectEntry ? projectEntry.login : "/login";
  const registeredHref = isProjectEntry
    ? `${projectEntry.login}&registered=true`
    : "/login?registered=true";

  // 链接通道：/register?verified=1&ticket=<t>&email=<e> 直达密码步；
  // /register?verify=failed 显示链接失效提示。首渲染时从 URL 解析初始状态。
  const linkTicket = searchParams.get("ticket") ?? "";
  const linkEmail = searchParams.get("email") ?? "";
  const isVerifiedLink =
    searchParams.get("verified") === "1" &&
    linkTicket.length > 0 &&
    linkTicket.length <= 200 &&
    isEmail(linkEmail);
  const linkFailed =
    searchParams.get("verify") === "failed" ||
    (searchParams.get("verified") === "1" && !isVerifiedLink);

  const [step, setStep] = useState(() => (isVerifiedLink ? 2 : 0));
  const [method, setMethod] = useState<IdentityType>("email");
  const label = method === "email" ? "邮箱" : "手机号";
  const [lastSent, setLastSent] = useState("");
  const [email, setEmail] = useState(() => (isVerifiedLink ? linkEmail : ""));
  const [ticket, setTicket] = useState<string | null>(() =>
    isVerifiedLink ? linkTicket : null
  );
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    linkFailed ? "验证链接已失效，请重新验证" : null
  );
  const [errorField, setErrorField] = useState<ErrorField>(null);
  const [showLoginLink, setShowLoginLink] = useState(false);
  const [resendLeft, setResendLeft] = useState(0);
  const [isResending, setIsResending] = useState(false);

  // 重新发送倒计时
  useEffect(() => {
    if (resendLeft <= 0) return;
    const timer = window.setInterval(() => {
      setResendLeft((value) => (value > 0 ? value - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendLeft]);

  function fail(message: string, field: ErrorField, loginLink = false): never {
    setError(message);
    setErrorField(field);
    setShowLoginLink(loginLink);
    throw new Error(message);
  }

  async function postJson(url: string, body: Record<string, unknown>) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      resendAfter?: number;
      ticket?: string;
      error?: string | Record<string, string[]>;
    };
    return { res, data };
  }

  /** 发送验证邮件；失败时设置错误并抛出让 Stepper 停留在当前步 */
  async function sendVerification() {
    const identifier = parseLoginIdentifier(email);
    if (!identifier || identifier.type !== method) fail(`${label}格式不正确`, "email");
    const { res, data } = await postJson("/api/auth/verify/send", {
      identifier: email.trim(),
      ...(isProjectEntry ? { intent: projectEntry.intent } : {}),
    }).catch(() => fail("网络异常，请稍后重试", null));

    if (!res.ok) {
      if (res.status === 409) {
        fail(`该${label}已被注册`, "email", true);
      }
      if (res.status === 429) {
        fail("请求太频繁，请稍后再试", null);
      }
      const message =
        typeof data.error === "object" && data.error?.email?.[0]
          ? data.error.email[0]
          : typeof data.error === "string"
            ? data.error
            : "验证码发送失败，请稍后重试";
      fail(message, typeof data.error === "object" ? "email" : null);
    }

    setError(null);
    setErrorField(null);
    setShowLoginLink(false);
    setResendLeft(data.resendAfter ?? 60);
    setLastSent(email.trim());
  }

  /** 验证码通道：换取注册 ticket */
  async function verifyCode() {
    if (!CODE_PATTERN.test(code)) {
      fail("验证码应为 6 位数字", "code");
    }
    const { res, data } = await postJson("/api/auth/verify/code", {
      identifier: email.trim(),
      code,
    }).catch(() => fail("网络异常，请稍后重试", null));

    if (!res.ok) {
      if (res.status === 429) {
        fail("请求太频繁，请稍后再试", null);
      }
      const message =
        typeof data.error === "object" && data.error?.code?.[0]
          ? data.error.code[0]
          : typeof data.error === "string"
            ? data.error
            : "验证失败，请稍后重试";
      fail(message, "code");
    }

    if (!data.ticket) {
      fail("验证失败，请稍后重试", "code");
    }
    setTicket(data.ticket);
    setError(null);
    setErrorField(null);
  }

  /** 最终注册提交 */
  async function submitRegistration() {
    if (!agreed) {
      fail("请先阅读并勾选同意用户协议与隐私政策", null);
    }
    if (password.length < 8) {
      fail("密码至少需要 8 个字符", "password");
    }
    if (password !== confirmPassword) {
      fail("两次输入的密码不一致", "confirm");
    }
    if (!ticket) {
      setStep(0);
      fail("请先完成身份验证", null);
    }

    const { res, data } = await postJson("/api/auth/register", {
      identifier: email.trim(),
      password,
      ticket,
    }).catch(() => fail("网络异常，请稍后重试", null));

    if (!res.ok) {
      if (res.status === 409) {
        setStep(0);
        fail(`该${label}已被注册`, "email", true);
      }
      if (res.status === 429) {
        fail("请求太频繁，请稍后再试", null);
      }
      if (typeof data.error === "object" && data.error?.ticket?.[0]) {
        // ticket 非法/过期/已消费：回退到邮箱步重新验证
        setTicket(null);
        setStep(0);
        fail(data.error.ticket[0], null);
      }
      if (typeof data.error === "object" && data.error?.email?.[0]) {
        setStep(0);
        fail(data.error.email[0], "email");
      }
      fail(
        typeof data.error === "string" ? data.error : "注册失败，请稍后重试",
        null
      );
    }
  }

  async function handleStepChange(next: number) {
    if (step === 0 && next === 1) {
      if (lastSent !== email.trim() || resendLeft <= 0) await sendVerification();
    } else if (step === 1 && next === 2) {
      await verifyCode();
    } else if (step === 2 && next === 3) {
      await submitRegistration();
    }
    setStep(next);
  }

  async function handleResend() {
    setIsResending(true);
    setError(null);
    try {
      await sendVerification();
    } catch {
      // 错误已写入 state
    } finally {
      setIsResending(false);
    }
  }

  const errorBlock = error ? (
    <p id={errorId} className="text-sm text-[var(--color-error)]" role="alert">
      {error}
      {showLoginLink && (
        <>
          {" "}
          <Link
            href={loginHref}
            className="text-[var(--color-accent)] transition-colors hover:text-[var(--color-accent-hover)]"
          >
            去登录
          </Link>
        </>
      )}
    </p>
  ) : null;

  const steps: Step[] = [
    {
      id: "email",
      title: `填写${label}`,
      isValid: email.trim().length > 0,
      content: (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="email"
              className="block text-sm font-medium text-[var(--color-text-primary)]"
            >
              {label}
            </label>
            <Input
              id="email"
              name="email"
              type={method === "email" ? "email" : "tel"}
              autoComplete={method === "email" ? "email" : "tel"}
              required
              placeholder={method === "email" ? "you@example.com" : "11 位大陆手机号或 +86"}
              className="h-11 px-3"
              value={email}
              onChange={(event) => { setEmail(event.target.value); setTicket(null); setCode(""); }}
              aria-invalid={errorField === "email" || undefined}
              aria-describedby={error ? errorId : undefined}
            />
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {method === "email" ? "我们将向该邮箱发送验证邮件（验证码 + 验证链接）" : "发送 6 位短信验证码，有效期 5 分钟"}
            </p>
          </div>
          {errorBlock}
        </div>
      ),
    },
    {
      id: "verify",
      title: `${label}验证`,
      isValid: CODE_PATTERN.test(code),
      content: (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="code"
              className="block text-sm font-medium text-[var(--color-text-primary)]"
            >
              验证码
            </label>
            <Input
              id="code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              required
              placeholder="6 位数字验证码"
              className="h-11 px-3 font-mono tracking-widest"
              value={code}
              onChange={(event) =>
                setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
              }
              aria-invalid={errorField === "code" || undefined}
              aria-describedby={error ? errorId : undefined}
            />
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {method === "email" ? `验证邮件已发送至 ${email}，也可以直接点击邮件中的验证链接` : `短信验证码已发送至 ${maskIdentifier(parseLoginIdentifier(email)?.providerAccountId ?? email)}`}
            </p>
          </div>
          {errorBlock}
          <button
            type="button"
            onClick={handleResend}
            disabled={resendLeft > 0 || isResending}
            className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-md)] px-3 text-sm font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-interaction-hover)] transition-colors duration-150 disabled:opacity-50"
          >
            {isResending && <Loader2 size={14} className="animate-spin" />}
            {resendLeft > 0 ? `重新发送（${resendLeft}s）` : "重新发送"}
          </button>
        </div>
      ),
    },
    {
      id: "password",
      title: "设置密码",
      isValid: password.length >= 8 && confirmPassword.length > 0,
      content: (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="password"
              className="block text-sm font-medium text-[var(--color-text-primary)]"
            >
              密码
            </label>
            <PasswordInput
              id="password"
              name="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="至少 8 个字符"
              className="h-11 px-3 pr-11 font-mono"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={errorField === "password" || undefined}
              aria-describedby={
                error
                  ? `${errorId} register-password-strength register-password-help`
                  : "register-password-strength register-password-help"
              }
            />
            <PasswordStrength
              id="register-password-strength"
              password={password}
            />
            <p
              id="register-password-help"
              className="text-xs leading-5 text-[var(--color-text-tertiary)]"
            >
              支持中文与全角符号，登录时需逐字一致；需使用中文输入法时，可先点右侧图标显示密码。
            </p>
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="confirmPassword"
              className="block text-sm font-medium text-[var(--color-text-primary)]"
            >
              确认密码
            </label>
            <PasswordInput
              id="confirmPassword"
              name="confirmPassword"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="再次输入密码"
              className="h-11 px-3 pr-11 font-mono"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              aria-invalid={errorField === "confirm" || undefined}
              aria-describedby={error ? errorId : undefined}
            />
          </div>
          <div className="flex items-start gap-2">
            <input
              id="agreement"
              name="agreement"
              type="checkbox"
              checked={agreed}
              onChange={(event) => setAgreed(event.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
            />
            <label
              htmlFor="agreement"
              className="text-xs leading-5 text-[var(--color-text-secondary)]"
            >
              注册登录即代表已阅读并同意我们的
              <Link
                href="/legal/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--color-accent)] underline underline-offset-2 transition-colors hover:text-[var(--color-accent-hover)]"
              >
                用户协议
              </Link>
              与
              <Link
                href="/legal/privacy"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--color-accent)] underline underline-offset-2 transition-colors hover:text-[var(--color-accent-hover)]"
              >
                隐私政策
              </Link>
            </label>
          </div>
          {errorBlock}
        </div>
      ),
    },
    {
      id: "done",
      title: "注册完成",
      isValid: true,
      content: (
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-success-muted)] text-[var(--color-success)]">
            <Check size={20} strokeWidth={2.5} />
          </span>
          <p className="text-sm font-medium text-[var(--color-text-primary)]">
            注册成功
          </p>
          <p className="text-sm text-[var(--color-text-secondary)]">
            账户 {email} 已创建，现在可以登录了
          </p>
          <Link
            href={registeredHref}
            className="mt-2 inline-flex h-8 items-center rounded-[var(--radius-md)] px-4 text-sm font-medium bg-[var(--color-accent)] text-[var(--color-accent-contrast)] hover:bg-[var(--color-accent-hover)] transition-colors duration-150"
          >
            去登录
          </Link>
        </div>
      ),
    },
  ];

  return (
    <AuthShell
      title="创建你的账户"
      subtitle="验证邮箱或手机号，建立属于你的 LumenLab 学习工作台。"
      footer={
        <>
          已有账户？{" "}
          <Link
            href={loginHref}
            className="inline-flex min-h-11 min-w-11 items-center justify-center px-1 text-[var(--color-accent)] transition-colors hover:text-[var(--color-accent-hover)]"
          >
            登录
          </Link>
        </>
      }
    >
      {step === 0 && <div className="mb-5 flex gap-2" role="group" aria-label="注册方式">
        {(["email", "phone"] as const).map((type) => <button key={type} type="button"
          aria-pressed={method === type}
          className={`h-9 flex-1 rounded-md px-3 text-sm transition-colors ${method === type ? "bg-[var(--color-accent-muted)] text-[var(--color-accent-hover)]" : "text-[var(--color-text-secondary)] hover:bg-[var(--color-interaction-hover)]"}`}
          onClick={() => { setMethod(type); setEmail(""); setCode(""); setTicket(null); setError(null); setErrorField(null); setPassword(""); setConfirmPassword(""); }}>
          {type === "email" ? "邮箱" : "手机号"}
        </button>)}
      </div>}
      <Stepper
        steps={steps}
        currentStep={step}
        onStepChange={handleStepChange}
        onComplete={() => navigatePublic(registeredHref, router.push)}
        allowForwardJump={false}
        variant="compact"
        nextLabel={
          step === 0 ? (method === "email" ? "发送验证邮件" : "发送短信验证码") : step === 1 ? "验证" : "创建账户"
        }
        completeLabel="去登录"
        pendingLabel={
          step === 0 ? "发送中…" : step === 1 ? "验证中…" : "创建中…"
        }
        backLabel="上一步"
      />
    </AuthShell>
  );
}

export default function RegisterPage() {
  return (
    <Suspense fallback={<div className="min-h-screen" />}>
      <RegisterFlow />
    </Suspense>
  );
}
