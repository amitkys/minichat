import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const sfPro = localFont({
  src: "./fonts/SF-Pro-Display-Medium.ttf",
  variable: "--font-sf-pro",
  display: "swap",
  weight: "500",
});

export const metadata: Metadata = {
  title: "Hush",
  description: "Minimal ephemeral chat rooms.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${sfPro.variable} dark h-full antialiased`}>
      <body className="min-h-full flex flex-col bg-[#0b141a] text-[#e9edef] selection:bg-[#00a884]/30 selection:text-[#e9edef]">
        {children}
      </body>
    </html>
  );
}
