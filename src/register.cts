import Module = require('node:module');
import hooks = require('./hooks.js');

// `node -r mappergen/register`, for CommonJS loaders such as ts-node and ts-node-dev. Node cannot
// install asynchronous module hooks from a required module, so this entry uses the synchronous
// ones where Node has them and otherwise relies on the CommonJS compile step alone.
const project = process.env['MAPPERGEN_PROJECT'] ?? 'tsconfig.json';
const runtime = hooks.createRuntimeHooks(project);

if (typeof Module.registerHooks === 'function') {
	Module.registerHooks({
		load: (url, context, nextLoad) => runtime.rewrite(url, context) ?? nextLoad(url, context),
	});
}
runtime.patchCommonJS();
