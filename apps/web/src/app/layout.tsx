import type { Metadata } from "next";
import { ServiceStatusBanner } from "@/components/common/ServiceStatusBanner";
import "./globals.css";

export const metadata: Metadata = {
  title: "Luxray — Autonomous API Intelligence & Reverse Engineering",
  description:
    "Transform browser network traffic into structured API intelligence, deterministic schemas, and production-ready OpenAPI 3.1 specifications.",
  icons: {
    icon: [
      { url: "/favicon.png", type: "image/png" },
    ],
    shortcut: "/favicon.png",
    apple: "/favicon.png",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased dark">
      <body className="min-h-full flex flex-col bg-[#050907] text-[#f4f4f5]">
        <ServiceStatusBanner />
        {children}
      </body>
    </html>
  );
}
