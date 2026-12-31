#!/usr/bin/env node
// Тонкая обёртка над utils/AutoUpdate: корень репозитория/дистрибутива — на уровень выше tools/.
import path = require('node:path');
const AutoUpdate = require('../utils/AutoUpdate') as { main: (root: string) => Promise<unknown> | unknown };

void AutoUpdate.main(path.resolve(__dirname, '..'));
