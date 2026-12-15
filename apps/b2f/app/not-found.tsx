import Link from "next/link";

export default function NotFound() {
  return (
    <div className="auth-wrap">
      <div className="card center auth-card">
        <h1>Page not found</h1>
        <p className="muted">The page you are looking for does not exist.</p>
        <Link className="btn" href="/">Go to the home page</Link>
      </div>
    </div>
  );
}
