import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import {
  ClerkProvider,
  SignIn,
  SignUp,
  useAuth,
  useClerk,
} from "@clerk/react";
import { publishableKeyFromHost } from "@clerk/react/internal";
import { shadcn } from "@clerk/themes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import LibraryPage from "@/pages/library";
import BookDetailPage from "@/pages/book-detail";
import ReaderPage from "@/pages/reader";
import ImportPage from "@/pages/import";
import AskPage from "@/pages/ask";
import ProfilePage from "@/pages/profile";
import NotFound from "@/pages/not-found";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1 },
  },
});

const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: "clerk",
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
    socialButtonsPlacement: "top" as const,
    socialButtonsVariant: "blockButton" as const,
  },
  variables: {
    colorPrimary: "#ff6a21",
    colorForeground: "#f6f0e8",
    colorMutedForeground: "#a4a6ad",
    colorDanger: "#ff6b6b",
    colorBackground: "#1c1f27",
    colorInput: "#15171d",
    colorInputForeground: "#f6f0e8",
    colorNeutral: "#3a3e48",
    fontFamily: "Inter, system-ui, sans-serif",
    borderRadius: "0.75rem",
  },
  elements: {
    rootBox: "w-full flex justify-center",
    cardBox:
      "bg-[#1c1f27] rounded-2xl w-[440px] max-w-full overflow-hidden border border-[#343945] shadow-2xl shadow-black/40",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: "text-[#f6f0e8] text-2xl font-semibold tracking-tight",
    headerSubtitle: "text-[#a4a6ad]",
    socialButtonsBlockButtonText: "text-[#f6f0e8] font-medium",
    formFieldLabel: "text-[#d6d0c8] font-medium",
    footerActionLink: "text-[#ff9a65] hover:text-[#ffb58e]",
    footerActionText: "text-[#a4a6ad]",
    dividerText: "text-[#858994]",
    identityPreviewEditButton: "text-[#ff9a65]",
    formFieldSuccessText: "text-emerald-400",
    alertText: "text-[#ffb4b4]",
    logoBox: "h-12 w-12",
    logoImage: "h-12 w-12 rounded-xl",
    socialButtonsBlockButton:
      "bg-[#252934] border-[#3a3e48] hover:bg-[#303541] transition-colors",
    formButtonPrimary:
      "bg-[#ff6a21] hover:bg-[#ff8247] text-[#15171d] font-semibold shadow-lg shadow-orange-950/30",
    formFieldInput:
      "bg-[#15171d] border-[#3a3e48] text-[#f6f0e8] placeholder:text-[#858994]",
    footerAction: "border-t border-[#343945]",
    dividerLine: "bg-[#3a3e48]",
    alert: "bg-red-950/30 border-red-900/60",
    otpCodeFieldInput: "bg-[#15171d] border-[#3a3e48] text-[#f6f0e8]",
    formFieldRow: "gap-2",
    main: "gap-6",
  },
};

function AuthBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="auth-shell min-h-[100dvh] px-4 py-10 sm:py-16">
      <div className="auth-shell__glow auth-shell__glow--one" />
      <div className="auth-shell__glow auth-shell__glow--two" />
      <div className="relative z-10 mx-auto flex w-full max-w-5xl flex-col items-center gap-8 lg:flex-row lg:items-center lg:justify-center lg:gap-16">
        <div className="hidden max-w-sm space-y-5 lg:block">
          <div className="flex items-center gap-3 text-[#f6f0e8]">
            <img src={`${basePath}/logo.svg`} alt="" className="h-12 w-12 rounded-xl" />
            <span className="font-serif text-2xl font-semibold">NoveLit</span>
          </div>
          <div>
            <p className="mb-3 text-xs font-semibold uppercase tracking-[0.28em] text-[#ff9a65]">
              Seu próximo capítulo
            </p>
            <h1 className="font-serif text-4xl leading-tight text-[#f6f0e8]">
              Entre na história. <span className="text-[#ff9a65]">Fique para a próxima página.</span>
            </h1>
            <p className="mt-4 text-sm leading-6 text-[#a4a6ad]">
              Guarde sua biblioteca, continue suas novels e deixe a leitura ganhar voz.
            </p>
          </div>
          <div className="flex gap-2 text-xs text-[#858994]">
            <span className="rounded-full border border-[#343945] px-3 py-1">Novels</span>
            <span className="rounded-full border border-[#343945] px-3 py-1">Animes</span>
            <span className="rounded-full border border-[#343945] px-3 py-1">Mangás</span>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

function SignInPage() {
  return (
    <AuthBackdrop>
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
        forceRedirectUrl={basePath || "/"}
        fallbackRedirectUrl={basePath || "/"}
      />
    </AuthBackdrop>
  );
}

function SignUpPage() {
  return (
    <AuthBackdrop>
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
        forceRedirectUrl={basePath || "/"}
        fallbackRedirectUrl={basePath || "/"}
      />
    </AuthBackdrop>
  );
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const previousUserId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (
        previousUserId.current !== undefined &&
        previousUserId.current !== userId
      ) {
        queryClient.clear();
      }
      previousUserId.current = userId;
    });
    return unsubscribe;
  }, [addListener]);

  return null;
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: "Bem-vindo de volta",
            subtitle: "Entre para continuar sua leitura",
          },
        },
        signUp: {
          start: {
            title: "Crie sua conta",
            subtitle: "Sua biblioteca começa aqui",
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ClerkQueryClientCacheInvalidator />
          <Router />
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function HomeRoute() {
  const { isLoaded } = useAuth();
  if (!isLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-2 w-16 overflow-hidden rounded-full bg-secondary">
          <div className="h-full w-2/3 animate-pulse rounded-full bg-primary" />
        </div>
      </div>
    );
  }
  return <LibraryPage />;
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={HomeRoute} />
      <Route path="/import" component={ImportPage} />
      <Route path="/profile" component={ProfilePage} />
      <Route path="/book/:id" component={BookDetailPage} />
      <Route path="/book/:id/ask" component={AskPage} />
      <Route path="/read/:id/chapter/:num" component={ReaderPage} />
      <Route path="/sign-in/*?" component={SignInPage} />
      <Route path="/sign-up/*?" component={SignUpPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  if (!clerkPubKey) {
    throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
  }

  return (
    <WouterRouter base={basePath}>
      <ClerkProviderWithRoutes />
    </WouterRouter>
  );
}

export default App;
