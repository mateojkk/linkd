import Dashboard from "@/components/Dashboard";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <Dashboard>{children}</Dashboard>;
}
