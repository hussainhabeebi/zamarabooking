"use client";
import { useState } from "react";

// Password field with a Show / Hide button, used by the sign-in and sign-up pages.
export function PasswordInput({ value, onChange, autoComplete, placeholder, minLength, name = "password" }: {
  value: string; onChange: (v: string) => void; autoComplete: string; placeholder?: string; minLength?: number; name?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <span className="login-password">
      <input type={show ? "text" : "password"} name={name} required minLength={minLength} value={value}
        onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} placeholder={placeholder} />
      <button type="button" onClick={() => setShow((v) => !v)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}>
        {show ? "Hide" : "Show"}
      </button>
    </span>
  );
}
