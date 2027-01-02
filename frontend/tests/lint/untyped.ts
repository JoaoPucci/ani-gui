// The project's ESLint, as a lint test runs it over a fixture: with no
// TypeScript program behind it.
//
// A fixture is text handed to `lintText` under a path no file is at,
// and the project service builds its program from the files on disk,
// so it refuses a `.ts` fixture as one it did not find. Building a
// program is also the slow part of a lint, slow enough to have spent a
// case's budget before. The rules these tests hold read the AST alone,
// which parses the same without a program, so they lint without one,
// and the rules that need one are turned off: they cannot run without
// it. Every real file is still linted with the program in `pnpm lint`.

import type { Linter } from 'eslint';

export const untyped: Linter.Config = {
	files: ['**/*.ts', '**/*.svelte'],
	languageOptions: { parserOptions: { projectService: false } },
	rules: {
		'@typescript-eslint/no-floating-promises': 'off',
		'@typescript-eslint/no-misused-promises': 'off'
	}
};
