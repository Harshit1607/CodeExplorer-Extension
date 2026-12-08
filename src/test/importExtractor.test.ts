import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { expandRustUseTree, parseSource } from '../importExtractor';
import { Language } from '../languages';

const modules = (content: string, language: Language) =>
    parseSource(content, language).imports.map(ref => ref.module).sort();
const refsOf = (content: string, language: Language) =>
    parseSource(content, language).imports.map(ref => `${ref.kind}:${ref.module}${ref.names.length ? ` [${ref.names.join(',')}]` : ''}`).sort();

describe('extraction: JavaScript / TypeScript', () => {
    it('finds static, side-effect, re-export, dynamic and require imports', () => {
        const src = `
import React, { useState } from 'react';
import type { Foo } from "./types";
import * as utils from './utils';
import {
    a,
    b as c,
} from '../multi';
import './side-effect.css';
export * from './reexported';
export { x } from './named-reexport';
const lazy = import('./lazy');
const fs = require('fs');
// import commented from './commented';
/* import blocked from './blocked'; */
const s = "import fake from './in-string'";
const t = import(\`./tpl/\${name}\`);
`;
        assert.deepEqual(modules(src, 'typescript'), [
            '../multi', './lazy', './named-reexport', './reexported', './side-effect.css',
            './types', './utils', 'fs', 'react',
        ]);
    });

    it('reads <script src> in Vue and Svelte files', () => {
        const vue = `<template><div/></template>\n<script src="./logic.ts"></script>\n<script setup>import X from './X.vue'</script>`;
        assert.deepEqual(modules(vue, 'vue'), ['./X.vue', './logic.ts']);
        assert.deepEqual(modules(`<script>import Child from './Child.svelte';</script>`, 'svelte'), ['./Child.svelte']);
    });
});

describe('extraction: Python', () => {
    it('handles from-imports, parenthesised lists, relative levels and plain imports', () => {
        const src = `
import os, sys as system
import pkg.sub.mod
from . import sibling
from ..core import (
    Engine,
    run as go,
)
from app.models import User, Post  # trailing comment
from x import *
"""
import not_real
"""
# import commented
`;
        assert.deepEqual(refsOf(src, 'python'), [
            'from:. [sibling]',
            'from:..core [Engine,run]',
            'from:app.models [User,Post]',
            'from:x [*]',
            'import:os',
            'import:pkg.sub.mod',
            'import:sys',
        ]);
    });

    it('does not swallow following lines into a plain import', () => {
        assert.deepEqual(modules('import os\nimport sys\n\nx = 1\n', 'python'), ['os', 'sys']);
    });
});

describe('extraction: Java and Kotlin', () => {
    it('reads Java package, imports, declarations and type references', () => {
        const parsed = parseSource(`
package com.acme.app;

import java.util.List;
import static com.acme.util.Strings.trim;
import com.acme.model.*;

public class Service implements Runnable {
    private Repo repo; // Helper is only in a comment
    String s = "Unused";
}
`, 'java');
        assert.equal(parsed.package, 'com.acme.app');
        assert.deepEqual(parsed.imports.map(r => `${r.kind}:${r.module}`).sort(), [
            'import:java.util.List', 'static:com.acme.util.Strings.trim', 'wildcard:com.acme.model.*',
        ]);
        assert.deepEqual(parsed.declared, ['Service']);
        assert.ok(parsed.refs.includes('Repo'));
        assert.ok(!parsed.refs.includes('Helper'));
        assert.ok(!parsed.refs.includes('Unused'));
    });

    it('reads Kotlin package, aliased and wildcard imports, and top-level declarations', () => {
        const parsed = parseSource(`
package com.acme.app

import com.acme.data.Repo
import com.acme.util.* 
import com.acme.text.format as fmt

data class User(val name: String)
object Registry
fun topLevel() = helper()
val VERSION = "1"
`, 'kotlin');
        assert.equal(parsed.package, 'com.acme.app');
        assert.deepEqual(parsed.imports.map(r => `${r.kind}:${r.module}`).sort(), [
            'import:com.acme.data.Repo', 'import:com.acme.text.format', 'wildcard:com.acme.util.*',
        ]);
        assert.deepEqual([...parsed.declared].sort(), ['Registry', 'User', 'VERSION', 'topLevel']);
        assert.ok(parsed.refs.includes('helper'));
    });
});

describe('extraction: Go', () => {
    it('reads single and grouped imports with aliases, and package declarations', () => {
        const parsed = parseSource(`
package handlers

import "fmt"
import (
    "net/http"
    store "example.com/app/internal/store"
    _ "example.com/app/internal/drivers"
)

type Handler struct{}
func New() *Handler { return store.Open() }
func (h *Handler) method() {}
const (
    Max = 1
)
`, 'go');
        assert.equal(parsed.package, 'handlers');
        assert.deepEqual(refsOf(`import "fmt"\nimport (\n"net/http"\nstore "example.com/app/internal/store"\n_ "x/drivers"\n)`, 'go'), [
            'import:example.com/app/internal/store [store]', 'import:fmt', 'import:net/http', 'import:x/drivers [_]',
        ]);
        assert.deepEqual([...parsed.declared].sort(), ['Handler', 'Max', 'New']);
        assert.ok(parsed.qualifiedRefs?.includes('store.Open'));
    });
});

describe('extraction: Rust', () => {
    it('expands use trees', () => {
        assert.deepEqual(expandRustUseTree('crate::a::{b, c::d as e, f::*, self}'), [
            'crate::a::b', 'crate::a::c::d', 'crate::a::f::*', 'crate::a',
        ]);
        assert.deepEqual(expandRustUseTree('std::{collections::{HashMap, HashSet}, fmt}'), [
            'std::collections::HashMap', 'std::collections::HashSet', 'std::fmt',
        ]);
    });

    it('reads use, mod and extern crate declarations', () => {
        const src = `
#[macro_use]
extern crate serde;
pub mod config;
mod inline { fn x() {} }
pub(crate) use crate::config::{Settings,
    load};
use super::util;
// use crate::commented;
`;
        assert.deepEqual(refsOf(src, 'rust'), [
            'mod:config', 'use:crate::config::Settings', 'use:crate::config::load', 'use:serde', 'use:super::util',
        ]);
    });
});

describe('extraction: C / C++', () => {
    it('distinguishes quoted and angle-bracket includes', () => {
        const src = '#include "util/strings.h"\n#  include <vector>\n#include <fmt/core.h>\n// #include "commented.h"\n';
        assert.deepEqual(refsOf(src, 'cpp'), ['include:util/strings.h', 'include_system:fmt/core.h', 'include_system:vector']);
        assert.deepEqual(refsOf('#include "a.h"\n', 'c'), ['include:a.h']);
    });
});

describe('extraction: C#', () => {
    it('reads usings, aliases, static and global usings, namespaces and types', () => {
        const parsed = parseSource(`
global using Acme.Shared;
using System;
using static Acme.Util.MathHelpers;
using Repo = Acme.Data.UserRepository;

namespace Acme.App;

public partial class Program : IService
{
    void Run() { using var s = Open(); var u = new User(); }
}
`, 'csharp');
        assert.equal(parsed.package, 'Acme.App');
        assert.deepEqual(refsOf(`global using Acme.Shared;\nusing System;\nusing static Acme.Util.MathHelpers;\nusing Repo = Acme.Data.UserRepository;`, 'csharp'), [
            'alias:Acme.Data.UserRepository', 'static:Acme.Util.MathHelpers', 'using:Acme.Shared [global]', 'using:System',
        ]);
        assert.deepEqual(parsed.declared, ['Program']);
        assert.ok(parsed.refs.includes('User') && parsed.refs.includes('IService'));
    });

    it('ignores a leading byte-order mark', () => {
        assert.deepEqual(modules('\uFEFFusing Acme.Data;\nnamespace Acme;', 'csharp'), ['Acme.Data']);
    });
});

describe('extraction: PHP', () => {
    it('reads namespace, use (incl. groups, functions, traits) and require/include', () => {
        const parsed = parseSource(`<?php
namespace App\\Http;

use App\\Models\\User;
use App\\Models\\{Post, Comment as C};
use function App\\Support\\helper;
use Illuminate\\Support\\Str as S;

require_once __DIR__ . '/bootstrap.php';
include 'config/settings.php';
# require 'commented.php';

class Controller {
    use LogsActivity;
    public function index() { $fn = function () use ($x) {}; }
}
`, 'php');
        assert.equal(parsed.package, 'App\\Http');
        assert.deepEqual(parsed.imports.map(r => `${r.kind}:${r.module}`).sort(), [
            'require:config/settings.php',
            'require_dir:/bootstrap.php',
            'use:App\\Models\\Comment',
            'use:App\\Models\\Post',
            'use:App\\Models\\User',
            'use:Illuminate\\Support\\Str',
            'use_function:App\\Support\\helper',
        ]);
        assert.deepEqual(parsed.declared, ['Controller']);
        assert.ok(parsed.refs.includes('LogsActivity'));
    });
});

describe('extraction: Ruby', () => {
    it('reads require, require_relative, load and autoload', () => {
        const src = `
require 'json'
require_relative "../lib/helper"
require("app/models/user")
load 'tasks/setup.rb'
autoload :Parser, 'my_gem/parser'
# require 'commented'
=begin
require 'in_block_comment'
=end
puts "require 'in_string'"
`;
        assert.deepEqual(refsOf(src, 'ruby'), [
            'require:app/models/user', 'require:json', 'require:my_gem/parser', 'require:tasks/setup.rb',
            'require_relative:../lib/helper',
        ]);
    });
});
