import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "User Guide & Documentation — Luxray Autonomous API Intelligence",
  description:
    "Learn how to install the Luxray agent CLI, connect your local machine, run autonomous API crawls, explore private and localhost endpoints, and export production-ready OpenAPI 3.1 specifications.",
};

export default function DocsLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return children;
}
