import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'node_modules/**/*',
      'data/**/*',
      'src/**/*',
      'server.ts',
      'vite.config.ts',
      'firestore.rules.test.ts',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
