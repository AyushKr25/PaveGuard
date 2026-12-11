import '@testing-library/jest-dom';
import { TextEncoder, TextDecoder } from 'util';
import { webcrypto } from 'crypto';

(global as any).TextEncoder = TextEncoder;
(global as any).TextDecoder = TextDecoder;

// Mock ResizeObserver
(global as any).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Mock IntersectionObserver
(global as any).IntersectionObserver = class IntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Mock matchMedia (DOM tests only; API/security tests run in node)
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: jest.fn().mockImplementation(query => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
}

// Mock navigator.geolocation
if (typeof navigator !== 'undefined') {
  Object.defineProperty(global.navigator, 'geolocation', {
    writable: true,
    value: {
      getCurrentPosition: jest.fn(),
      watchPosition: jest.fn(),
      clearWatch: jest.fn(),
    },
  });
}

// Use a real Web Crypto implementation. Tests must not receive a predictable
// or partial crypto object (security checks 11 and 18 exercise nonce/entropy).
const cryptoImpl = (globalThis.crypto as Crypto | undefined) ?? (webcrypto as unknown as Crypto);
if (typeof cryptoImpl.randomUUID !== 'function') {
  Object.defineProperty(cryptoImpl, 'randomUUID', {
    value: () => 'test-uuid-' + Math.random().toString(36).slice(2, 11),
  });
}
Object.defineProperty(global, 'crypto', {
  value: cryptoImpl,
  configurable: true,
});

// Suppress console.error in tests
const originalError = console.error;
beforeAll(() => {
  console.error = (...args) => {
    if (args[0]?.includes?.('Warning:')) return;
    originalError.call(console, ...args);
  };
});

afterAll(() => {
  console.error = originalError;
});