import React from 'react';
import type { FirestoreErrorInfo } from '../lib/firestoreErrors.ts';

interface ErrorBoundaryState {
  hasError: boolean;
  title: string;
  message: string;
}

function parseErrorMessage(error: Error): { title: string; message: string } {
  try {
    const parsed = JSON.parse(error.message) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.operationType === 'string' && typeof parsed.error === 'string') {
      const lower = parsed.error.toLowerCase();
      if (lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
        return {
          title: 'Access Restricted',
          message:
            'Your account does not have permission to access this cloud database record. Please sign in with an authorized account or contact your administrator.',
        };
      }
      if (lower.includes('quota') || lower.includes('resource-exhausted')) {
        return {
          title: 'Cloud Database Quota Reached',
          message:
            'The daily Firebase Firestore free-tier limit has been reached. Please try again after the quota resets or ask an administrator to check billing.',
        };
      }
      return {
        title: 'Cloud Database Error',
        message: 'A database synchronization error occurred. Please reload the page and try again.',
      };
    }
  } catch {
    // Not a structured FirestoreErrorInfo payload
  }

  return {
    title: 'Something Went Wrong',
    message: 'An unexpected error interrupted this screen. Reload the page to continue safely.',
  };
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      title: '',
      message: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const parsed = parseErrorMessage(error);
    return {
      hasError: true,
      title: parsed.title,
      message: parsed.message,
    };
  }

  componentDidCatch(error: Error) {
    console.error('Application error boundary caught:', error.message);
  }

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F8FAFF] flex items-center justify-center p-4">
          <div className="dp-card max-w-md w-full p-6 space-y-3 text-center">
            <h1 className="font-display text-lg font-bold text-[#263247]">{this.state.title}</h1>
            <p className="text-xs text-[#64748B] leading-relaxed">{this.state.message}</p>
            <div className="pt-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="h-9 px-4 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] text-white text-xs font-semibold"
              >
                Reload Application
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
