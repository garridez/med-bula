import { defineConfig } from '@adonisjs/core/app'

export default defineConfig({
  commands: [
    () => import('@adonisjs/core/commands'),
    () => import('@adonisjs/lucid/commands'),
  ],
  providers: [
    () => import('@adonisjs/core/providers/app_provider'),
    () => import('@adonisjs/core/providers/hash_provider'),
    {
      file: () => import('@adonisjs/core/providers/repl_provider'),
      environment: ['repl', 'test'],
    },
    () => import('@adonisjs/core/providers/vinejs_provider'),
    () => import('@adonisjs/cors/cors_provider'),
    () => import('@adonisjs/lucid/database_provider'),
    () => import('@adonisjs/auth/auth_provider'),
  ],
  preloads: [
    () => import('#start/routes'),
    () => import('#start/kernel'),
    () => import('#start/validator'),
    // Varredor da rede (conferência de chave Pix parada). Só no servidor web:
    // migration e comando não ficam rodando consulta à Efí.
    { file: () => import('#start/rede'), environment: ['web'] },
    // Varredor do dinheiro da consulta (cob, devolução, envio ao médico, conferência).
    { file: () => import('#start/dinheiro'), environment: ['web'] },
  ],
  tests: {
    suites: [
      {
        files: ['tests/unit/**/*.spec(.ts|.js)'],
        name: 'unit',
        timeout: 2000,
      },
      {
        files: ['tests/functional/**/*.spec(.ts|.js)'],
        name: 'functional',
        timeout: 30000,
      },
    ],
  },
  metaFiles: [
    {
      pattern: 'public/**',
      reloadServer: false,
    },
    {
      pattern: 'resources/views/**/*.edge',
      reloadServer: false,
    },
    // Modelos eletrônicos oficiais da Anvisa (NR A, B, B2 e RCE), usados
    // como fundo das receitas controladas. Não editar: a Anvisa proíbe
    // mudar o leiaute das Notificações de Receita.
    {
      pattern: 'resources/sncr/**',
      reloadServer: false,
    },
    // TUSS 22 da ANS, CID-10 do DATASUS e artigos da central de ajuda
    // (tuss:importar, cid:importar e ajuda:importar carregam no boot).
    {
      pattern: 'database/dados/**',
      reloadServer: false,
    },
  ],
})
