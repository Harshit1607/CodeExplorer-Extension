import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { cargoCrateName, parseJsonc, parsePnpmWorkspace } from '../importResolver';
import { deps, externals, scan } from './helpers';

describe('resolution: JavaScript / TypeScript', () => {
    it('probes extensions, index files and TS ESM .js specifiers', async () => {
        const r = await scan({
            'src/app.ts': `import { a } from './a.js';\nimport b from './lib';\nimport c from '../outside';\nimport React from 'react';\nimport './styles.css';`,
            'src/a.ts': 'export const a = 1;',
            'src/lib/index.tsx': 'export default 1;',
        });
        assert.deepEqual(deps(r, 'src/app.ts'), ['src/a.ts', 'src/lib/index.tsx']);
        assert.deepEqual(externals(r, 'src/app.ts'), ['../outside', './styles.css', 'react']);
    });

    it('applies tsconfig baseUrl and paths, following extends', async () => {
        const r = await scan({
            'tsconfig.base.json': `{
                // comments and trailing commas are allowed
                "compilerOptions": {
                    "baseUrl": ".",
                    "paths": { "@core/*": ["packages/core/src/*"], "@config": ["config/index.ts"], },
                },
            }`,
            'apps/web/tsconfig.json': '{ "extends": "../../tsconfig.base.json" }',
            'apps/web/main.ts': `import { x } from '@core/x';\nimport cfg from '@config';\nimport util from 'shared/util';`,
            'packages/core/src/x.ts': 'export const x = 1;',
            'config/index.ts': 'export default {};',
            'shared/util.ts': 'export default 1;',
        });
        assert.deepEqual(deps(r, 'apps/web/main.ts'), ['config/index.ts', 'packages/core/src/x.ts', 'shared/util.ts']);
    });

    it('resolves paths relative to the config when baseUrl is not set', async () => {
        const r = await scan({
            'web/jsconfig.json': '{ "compilerOptions": { "paths": { "~lib/*": ["./src/lib/*"] } } }',
            'web/src/page.js': `import h from '~lib/helper';\nimport other from 'helper';`,
            'web/src/lib/helper.js': 'module.exports = 1;',
            'helper.js': '',
        });
        assert.deepEqual(deps(r, 'web/src/page.js'), ['web/src/lib/helper.js']);
        assert.deepEqual(externals(r, 'web/src/page.js'), ['helper']);
    });

    it('links npm/yarn workspace packages by name, via exports, main and src fallbacks', async () => {
        const r = await scan({
            'package.json': JSON.stringify({ name: 'root', private: true, workspaces: ['packages/*'] }),
            'packages/ui/package.json': JSON.stringify({ name: '@acme/ui', main: 'dist/index.js' }),
            'packages/ui/src/index.ts': 'export const Button = 1;',
            'packages/ui/src/theme.ts': 'export const theme = 1;',
            'packages/utils/package.json': JSON.stringify({
                name: '@acme/utils',
                exports: { '.': { import: './lib/main.mjs' }, './fmt/*': './lib/fmt/*.mjs' },
            }),
            'packages/utils/lib/main.mjs': 'export {};',
            'packages/utils/lib/fmt/date.mjs': 'export {};',
            'examples/react/package.json': JSON.stringify({ name: 'react' }),
            'examples/react/index.js': '',
            'app.ts': `import { Button } from '@acme/ui';\nimport { theme } from '@acme/ui/theme';\nimport u from '@acme/utils';\nimport d from '@acme/utils/fmt/date';\nimport React from 'react';`,
        });
        assert.deepEqual(deps(r, 'app.ts'), [
            'packages/ui/src/index.ts', 'packages/ui/src/theme.ts', 'packages/utils/lib/fmt/date.mjs', 'packages/utils/lib/main.mjs',
        ]);
        // examples/react is not a declared workspace, so `react` stays external
        assert.deepEqual(externals(r, 'app.ts'), ['react']);
    });

    it('reads pnpm-workspace.yaml', async () => {
        assert.deepEqual(parsePnpmWorkspace("packages:\n  - 'libs/*'\n  - \"apps/**\" # comment\n  - '!**/test/**'\ncatalog:\n  - nope\n"),
            ['libs/*', 'apps/**', '!**/test/**']);
        const r = await scan({
            'pnpm-workspace.yaml': "packages:\n  - 'libs/*'\n",
            'libs/core/package.json': JSON.stringify({ name: 'core-lib' }),
            'libs/core/index.js': '',
            'main.js': "const core = require('core-lib');",
        });
        assert.deepEqual(deps(r, 'main.js'), ['libs/core/index.js']);
    });

    it('keeps the @/ and ~/ alias conventions', async () => {
        const r = await scan({
            'src/components/Button.vue': '<script setup lang="ts">import { cn } from "@/lib/utils";</script>',
            'src/lib/utils.ts': '',
        });
        assert.deepEqual(deps(r, 'src/components/Button.vue'), ['src/lib/utils.ts']);
    });

    it('parses JSON with comments', () => {
        assert.deepEqual(parseJsonc('{ "a": "http://x", /* b */ "c": [1,], }'), { a: 'http://x', c: [1] });
    });
});

describe('resolution: Python', () => {
    it('resolves relative imports with levels and from-imported submodules', async () => {
        const r = await scan({
            'pkg/__init__.py': '',
            'pkg/core/__init__.py': '',
            'pkg/core/engine.py': '',
            'pkg/api/__init__.py': '',
            'pkg/api/routes.py': 'from ..core import engine\nfrom . import schemas\nfrom .schemas import Item\n',
            'pkg/api/schemas.py': '',
        });
        assert.deepEqual(deps(r, 'pkg/api/routes.py'), ['pkg/api/schemas.py', 'pkg/core/engine.py']);
    });

    it('resolves absolute imports in a src/ layout and treats the rest as external', async () => {
        const r = await scan({
            'src/myapp/__init__.py': '',
            'src/myapp/models.py': '',
            'src/myapp/services/billing.py': 'import myapp.models\nfrom myapp import models\nimport requests\nfrom myapp.services.tax import rate\n',
            'src/myapp/services/tax.py': 'rate = 1',
            'tests/test_billing.py': 'from myapp.services.billing import charge\n',
        });
        assert.deepEqual(deps(r, 'src/myapp/services/billing.py'), ['src/myapp/models.py', 'src/myapp/services/tax.py']);
        assert.deepEqual(externals(r, 'src/myapp/services/billing.py'), ['requests']);
        assert.deepEqual(deps(r, 'tests/test_billing.py'), ['src/myapp/services/billing.py']);
    });

    it('keeps standard-library imports external when a nested project module shares their name', async () => {
        const r = await scan({
            'myproj/__init__.py': '',
            'myproj/utils/__init__.py': '',
            'myproj/utils/json.py': '',
            'pkg/__init__.py': '',
            'pkg/typing.py': '',
            'app/logging.py': '',
            'tests/json/decoder.py': '',
            'main.py': 'import json\nimport json.decoder\nimport logging\nfrom typing import List\nfrom myproj.utils import json as pjson\n',
            'myproj/utils/codec.py': 'import json\n',
        });
        assert.deepEqual(deps(r, 'main.py'), ['myproj/utils/json.py']);
        assert.deepEqual(externals(r, 'main.py'), ['json', 'json.decoder', 'logging', 'typing']);
        assert.deepEqual(externals(r, 'myproj/utils/codec.py'), ['json']);
    });

    it('resolves imports of sibling modules from a flat script directory', async () => {
        const r = await scan({
            'backend/requirements.txt': 'flask\n',
            'backend/app.py': 'from models import User\nimport config\n',
            'backend/models.py': 'class User: pass\n',
            'backend/config.py': '',
        });
        assert.deepEqual(deps(r, 'backend/app.py'), ['backend/config.py', 'backend/models.py']);
    });

    it('resolves sibling packages from inside a package of an app with no packaging file', async () => {
        const r = await scan({
            'backend/manage.py': '',
            'backend/requirements.txt': 'django\n',
            'backend/accounts/__init__.py': '',
            'backend/accounts/models.py': 'class Profile: pass\n',
            'backend/polls/__init__.py': '',
            'backend/polls/views.py': 'from accounts.models import Profile\n',
        });
        assert.deepEqual(deps(r, 'backend/polls/views.py'), ['backend/accounts/models.py']);
        assert.deepEqual(externals(r, 'backend/polls/views.py'), []);
    });

    it('resolves namespace packages, src/ modules and modules beside a Python project file', async () => {
        const r = await scan({
            'ns/sub/mod.py': '',
            'src/helpers.py': '',
            'backend/pyproject.toml': '[project]\nname = "backend"\n',
            'backend/config.py': '',
            'backend/app/main.py': 'import config\nimport helpers\nimport ns.sub.mod\n',
        });
        assert.deepEqual(deps(r, 'backend/app/main.py'), ['backend/config.py', 'ns/sub/mod.py', 'src/helpers.py']);
    });
});

describe('resolution: Java and Kotlin', () => {
    it('resolves classes by package, static/wildcard imports and same-package references', async () => {
        const r = await scan({
            'src/main/java/com/acme/model/User.java': 'package com.acme.model;\npublic class User {}',
            'src/main/java/com/acme/model/Order.java': 'package com.acme.model;\npublic class Order { User owner; }',
            'src/main/java/com/acme/model/Unused.java': 'package com.acme.model;\npublic class Unused {}',
            'src/main/java/com/acme/util/Strings.java': 'package com.acme.util;\npublic final class Strings { public static String trim(String s) { return s; } }',
            'src/main/java/com/acme/app/Service.java': `package com.acme.app;
import com.acme.model.*;
import static com.acme.util.Strings.trim;
import java.util.List;
public class Service { Order order; Helper helper; }`,
            'src/main/java/com/acme/app/Helper.java': 'package com.acme.app;\nclass Helper {}',
        });
        assert.deepEqual(deps(r, 'src/main/java/com/acme/app/Service.java'), [
            'src/main/java/com/acme/app/Helper.java',
            'src/main/java/com/acme/model/Order.java',
            'src/main/java/com/acme/util/Strings.java',
        ]);
        assert.deepEqual(externals(r, 'src/main/java/com/acme/app/Service.java'), ['java.util.List']);
        assert.deepEqual(deps(r, 'src/main/java/com/acme/model/Order.java'), ['src/main/java/com/acme/model/User.java']);
    });

    it('does not link files in one package through names each declares itself', async () => {
        const r = await scan({
            'app/src/main/java/com/acme/ui/FooAdapter.java': 'package com.acme.ui;\npublic class FooAdapter { static class ViewHolder {} ViewHolder h; }',
            'app/src/main/java/com/acme/ui/BarAdapter.java': 'package com.acme.ui;\npublic class BarAdapter { static class ViewHolder {} ViewHolder h; }',
            'scripts/a.kt': 'package tools\nfun main() {}',
            'scripts/b.kt': 'package tools\nfun main() {}',
            'cmd/file_unix.go': 'package cmd\nfunc openFile() {}\nfunc run() { openFile() }',
            'cmd/file_windows.go': 'package cmd\nfunc openFile() {}\nfunc run2() { openFile() }',
        });
        assert.deepEqual(deps(r, 'app/src/main/java/com/acme/ui/FooAdapter.java'), []);
        assert.deepEqual(deps(r, 'app/src/main/java/com/acme/ui/BarAdapter.java'), []);
        assert.deepEqual(deps(r, 'scripts/a.kt'), []);
        assert.deepEqual(deps(r, 'cmd/file_unix.go'), []);
    });

    it('lets Kotlin and Java import each other, including top-level functions', async () => {
        const r = await scan({
            'app/src/main/kotlin/com/acme/Main.kt': `package com.acme
import com.acme.data.Repository
import com.acme.util.formatName
fun main() { Repository(); formatName(""); localHelper() }`,
            'app/src/main/kotlin/com/acme/Helpers.kt': 'package com.acme\nfun localHelper() = 1',
            'app/src/main/kotlin/com/acme/util/Text.kt': 'package com.acme.util\nfun formatName(s: String) = s',
            'app/src/main/java/com/acme/data/Repository.java': 'package com.acme.data;\npublic class Repository {}',
            'app/src/main/java/com/acme/data/Legacy.java': 'package com.acme.data;\nimport com.acme.util.TextKt;\nclass Legacy {}',
        });
        assert.deepEqual(deps(r, 'app/src/main/kotlin/com/acme/Main.kt'), [
            'app/src/main/java/com/acme/data/Repository.java',
            'app/src/main/kotlin/com/acme/Helpers.kt',
            'app/src/main/kotlin/com/acme/util/Text.kt',
        ]);
        assert.deepEqual(deps(r, 'app/src/main/java/com/acme/data/Legacy.java'), ['app/src/main/kotlin/com/acme/util/Text.kt']);
    });
});

describe('resolution: Go', () => {
    it('resolves module-local packages to the files declaring the used symbols', async () => {
        const r = await scan({
            'go.mod': 'module example.com/shop\n\ngo 1.22\n',
            'cmd/server/main.go': `package main
import (
    "fmt"
    "example.com/shop/internal/store"
    cfg "example.com/shop/internal/config"
)
func main() { fmt.Println(store.Open(), cfg.Load()); run() }`,
            'cmd/server/run.go': 'package main\nfunc run() {}',
            'internal/store/store.go': 'package store\nfunc Open() *DB { return nil }',
            'internal/store/db.go': 'package store\ntype DB struct{}',
            'internal/store/store_test.go': 'package store\nfunc TestOpen() {}',
            'internal/config/config.go': 'package config\nfunc Load() int { return 1 }',
            'internal/config/defaults.go': 'package config\nconst Default = 1',
        });
        assert.deepEqual(deps(r, 'cmd/server/main.go'), [
            'cmd/server/run.go', 'internal/config/config.go', 'internal/store/store.go',
        ]);
        assert.deepEqual(externals(r, 'cmd/server/main.go'), ['fmt']);
        assert.deepEqual(deps(r, 'internal/store/store.go'), ['internal/store/db.go']);
    });
});

describe('resolution: Rust', () => {
    it('resolves mod declarations and crate/self/super paths', async () => {
        const r = await scan({
            'Cargo.toml': '[package]\nname = "my-app"\n',
            'src/main.rs': 'mod config;\nmod net;\nuse crate::config::Settings;\nuse serde::Deserialize;\nfn main() {}',
            'src/config.rs': 'pub struct Settings;',
            'src/net/mod.rs': 'pub mod client;\nuse super::config::Settings;',
            'src/net/client.rs': 'use self::inner::X;\nuse crate::net::helpers;\nmod inner;',
            'src/net/client/inner.rs': '',
            'src/net/helpers.rs': '',
        });
        assert.deepEqual(deps(r, 'src/main.rs'), ['src/config.rs', 'src/net/mod.rs']);
        assert.deepEqual(externals(r, 'src/main.rs'), ['serde::Deserialize']);
        assert.deepEqual(deps(r, 'src/net/mod.rs'), ['src/config.rs', 'src/net/client.rs']);
        assert.deepEqual(deps(r, 'src/net/client.rs'), ['src/net/client/inner.rs', 'src/net/helpers.rs']);
    });

    it('resolves other crates of a Cargo workspace by crate name', async () => {
        const r = await scan({
            'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
            'crates/core-lib/Cargo.toml': '[package]\nname = "core-lib"\n\n[lib]\nname = "acme_core"\n',
            'crates/core-lib/src/lib.rs': 'pub mod model;',
            'crates/core-lib/src/model.rs': '',
            'crates/cli/Cargo.toml': '[package]\nname = "cli"\n',
            'crates/cli/src/main.rs': 'use acme_core::model::Thing;\nuse acme_core;\nfn main() {}',
        });
        assert.deepEqual(deps(r, 'crates/cli/src/main.rs'), ['crates/core-lib/src/lib.rs', 'crates/core-lib/src/model.rs']);
        assert.equal(cargoCrateName('[package]\nname = "a-b"\n[dependencies]\nname = "x"\n'), 'a-b');
    });

    it('honours explicit [[bin]] / [lib] target paths outside src/', async () => {
        const r = await scan({
            'Cargo.toml': '[package]\nname = "rg"\n\n[[bin]]\npath = "crates/core/main.rs"\nname = "rg"\n',
            'build.rs': 'fn main() {}',
            'crates/core/main.rs': 'mod flags;\nuse crate::flags::Args;\nfn main() {}',
            'crates/core/flags/mod.rs': 'mod parse;\nuse crate::Missing;',
            'crates/core/flags/parse.rs': '',
        });
        assert.deepEqual(deps(r, 'crates/core/main.rs'), ['crates/core/flags/mod.rs']);
        assert.deepEqual(deps(r, 'crates/core/flags/mod.rs'), ['crates/core/flags/parse.rs', 'crates/core/main.rs']);
        assert.deepEqual(deps(r, 'build.rs'), []);
    });
});

describe('resolution: C / C++', () => {
    it('resolves quoted includes locally, then by suffix, and project <...> headers', async () => {
        const r = await scan({
            'src/main.cpp': '#include "util.h"\n#include "net/socket.hpp"\n#include <vector>\n#include <fmt/core.h>\n',
            'src/util.h': '',
            'src/util.c': '#include "util.h"\n#include <config.h>\n',
            'include/net/socket.hpp': '',
            'third_party/fmt/include/fmt/core.h': '',
            'a/config.h': '',
            'b/config.h': '',
        });
        assert.deepEqual(deps(r, 'src/main.cpp'), ['include/net/socket.hpp', 'src/util.h', 'third_party/fmt/include/fmt/core.h']);
        assert.deepEqual(externals(r, 'src/main.cpp'), ['vector']);
        // ambiguous <config.h> is treated as a system header
        assert.deepEqual(deps(r, 'src/util.c'), ['src/util.h']);
        assert.equal(r.files.get('src/util.c')?.language, 'c');
    });
});

describe('resolution: C#', () => {
    it('links files declaring types used through usings, aliases, global usings and enclosing namespaces', async () => {
        const r = await scan({
            'Models/User.cs': 'namespace Acme.Models;\npublic class User {}',
            'Models/Order.cs': 'namespace Acme.Models { public record Order(User Owner); }',
            'Models/Invoice.cs': 'namespace Acme.Models;\npublic class Invoice {}',
            'Data/Repo.cs': 'namespace Acme.Data;\npublic class UserRepository {}',
            'Util/MathHelpers.cs': 'namespace Acme.Util;\npublic static class MathHelpers {}',
            'Core/Clock.cs': 'namespace Acme;\npublic class Clock {}',
            'GlobalUsings.cs': 'global using Acme.Models;',
            'Program.cs': `using System;
using static Acme.Util.MathHelpers;
using Repo = Acme.Data.UserRepository;
namespace Acme.App
{
    class Program { static void Main() { var u = new User(); var c = new Clock(); Repo r; Console.WriteLine(); } }
}`,
        });
        assert.deepEqual(deps(r, 'Program.cs'), ['Core/Clock.cs', 'Data/Repo.cs', 'Models/User.cs', 'Util/MathHelpers.cs']);
        assert.deepEqual(externals(r, 'Program.cs'), ['System']);
        assert.deepEqual(deps(r, 'Models/Order.cs'), ['Models/User.cs']);
    });
});

describe('resolution: PHP', () => {
    it('resolves use statements by namespace, PSR-4 and path suffix, plus require/include', async () => {
        const r = await scan({
            'composer.json': JSON.stringify({ autoload: { 'psr-4': { 'Acme\\': 'src/' } } }),
            'src/Http/Controller.php': `<?php
namespace Acme\\Http;
use Acme\\Models\\User;
use Acme\\Support\\{Str, Arr};
use function Acme\\helpers\\format_money;
use Illuminate\\Support\\Collection;
require_once __DIR__ . '/../bootstrap.php';
class Controller { use Concerns\\X; public function show() { return new Request(); } }`,
            'src/Http/Request.php': '<?php\nnamespace Acme\\Http;\nclass Request {}',
            'src/Models/User.php': '<?php\nnamespace Acme\\Models;\nclass User {}',
            'src/Support/Str.php': '<?php\n// no namespace declaration: found through PSR-4\nclass Str {}',
            'src/Support/Arr.php': '<?php\nnamespace Acme\\Support;\nfinal class Arr {}',
            'src/helpers/money.php': '<?php\nnamespace Acme\\helpers;\nfunction format_money($x) { return $x; }',
            'src/bootstrap.php': '<?php\ninclude "config/app.php";',
            'src/config/app.php': '<?php return [];',
        });
        assert.deepEqual(deps(r, 'src/Http/Controller.php'), [
            'src/Http/Request.php', 'src/Models/User.php', 'src/Support/Arr.php', 'src/Support/Str.php',
            'src/bootstrap.php', 'src/helpers/money.php',
        ]);
        assert.deepEqual(externals(r, 'src/Http/Controller.php'), ['Illuminate\\Support\\Collection']);
        assert.deepEqual(deps(r, 'src/bootstrap.php'), ['src/config/app.php']);
    });

    it('falls back to a case-insensitive path suffix without composer.json', async () => {
        const r = await scan({
            'app/Models/Post.php': '<?php\nclass Post {}',
            'routes/web.php': '<?php\nuse App\\Models\\Post;',
        });
        assert.deepEqual(deps(r, 'routes/web.php'), ['app/Models/Post.php']);
    });
});

describe('resolution: Ruby', () => {
    it('resolves require_relative and project requires from lib/', async () => {
        const r = await scan({
            'lib/my_gem.rb': "require 'my_gem/version'\nrequire 'json'\nrequire_relative 'my_gem/parser'\n",
            'lib/my_gem/version.rb': '',
            'lib/my_gem/parser.rb': "require_relative '../my_gem'",
            'spec/parser_spec.rb': "require 'my_gem'\nrequire_relative '../lib/my_gem/parser.rb'\n",
        });
        assert.deepEqual(deps(r, 'lib/my_gem.rb'), ['lib/my_gem/parser.rb', 'lib/my_gem/version.rb']);
        assert.deepEqual(externals(r, 'lib/my_gem.rb'), ['json']);
        assert.deepEqual(deps(r, 'lib/my_gem/parser.rb'), ['lib/my_gem.rb']);
        assert.deepEqual(deps(r, 'spec/parser_spec.rb'), ['lib/my_gem.rb', 'lib/my_gem/parser.rb']);
    });
});

describe('scanning', () => {
    it('assigns languages and skips dependency/build directories', async () => {
        const r = await scan({
            'a.kts': '', 'b.cs': '', 'c.php': '', 'd.rb': '', 'e.hpp': '', 'f.kt': '',
            'node_modules/x/index.js': '', 'obj/Debug/gen.cs': '', 'vendor/autoload.php': '', 'notes.txt': '',
        });
        assert.deepEqual(r.fileList.sort(), ['a.kts', 'b.cs', 'c.php', 'd.rb', 'e.hpp', 'f.kt']);
        assert.deepEqual(['a.kts', 'b.cs', 'c.php', 'd.rb', 'e.hpp'].map(f => r.files.get(f)?.language),
            ['kotlin', 'csharp', 'php', 'ruby', 'cpp']);
        assert.deepEqual(r.importedBy.size, 0);
    });
});
