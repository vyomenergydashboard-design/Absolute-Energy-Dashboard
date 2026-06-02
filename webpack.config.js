/* eslint-disable comma-dangle */
/* eslint-disable no-undef */
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const LodashModuleReplacementPlugin = require('lodash-webpack-plugin');
const TerserPlugin = require('terser-webpack-plugin');
const NodePolyfillPlugin = require('node-polyfill-webpack-plugin');
const { DefinePlugin } = require('webpack');
const { resolve: _resolve } = require('path');

const BUILD_DIR = _resolve(__dirname, 'src/client/public/app');
const APP_DIR = _resolve(__dirname, 'src/client/app');

const config = {
	// Enable sourcemaps for debugging webpack's output.
	devtool: process.env.NODE_ENV === 'production' ? false : 'source-map',
	entry: {
		application: APP_DIR + '/index.tsx',
	},
	cache: false,
	resolve: {
		fallback: {
			'buffer': require.resolve('buffer/'),
			'assert': require.resolve('assert/'),
			'stream': require.resolve('stream-browserify'),
			'fs': false
		},
		// Add '.ts' and '.tsx' as resolvable extensions.
		extensions: ['.css', '.ts', '.tsx', '.js', '.jsx', '.json']
	},
	watchOptions: {
		poll: 1000,
		ignored: /node_modules|src\/client\/public\/app/,
	},

	// Ignore warnings about bundle size
	performance: {
		hints: false
	},
	module: {
		rules: [
			{
				test: /\.m?js$/,
				resolve: {
					fullySpecified: false
				}
			},
			// All TypeScript ('.ts' or '.tsx') will be handled by 'awesome-typescript-loader'.
			{ test: /\.[jt]sx?$/, exclude: /node_modules/, use: { loader: 'ts-loader', options: { transpileOnly: true } } },
			{
				test: /\.(png|jpe?g|gif|svg)$/i,
				type: 'asset/resource'
			},
			// CSS stylesheet loader.
			{
				test: /\.css$/, use: [
					{ loader: 'style-loader' },
					{ loader: 'css-loader' }
				]
			},
			// All output '.js' files will have any sourcemaps re-processed by 'source-map-loader'.
			{ enforce: 'pre', test: /\.js$/, exclude: /node_modules/, use: [{ loader: 'source-map-loader' }] }
		]
	},
	output: {
		filename: 'bundle.js',
		path: BUILD_DIR
	},
	plugins: [
		new LodashModuleReplacementPlugin(),
		new NodePolyfillPlugin()
	]
};

if (process.env.NODE_ENV === 'production') {
	config.plugins.push(
		new DefinePlugin({
			'process.env': {
				NODE_ENV: JSON.stringify('production')
			}
		}),
	);

	// Use Terser as an optimization minimizer (not a plugin entry)
	config.optimization 	= {
		minimize: true,
		minimizer: [
			new TerserPlugin({
				parallel: false,
				extractComments: false,
				terserOptions: {
					format: { comments: false }
				}
			})
		]
	};
}

module.exports = config;
