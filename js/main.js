// main.js — ES module entry point. Imports all game modules in dependency order.
// Each import runs the module's top-level code, wiring functions and constants
// onto the Neo global.

(function () {
	let __dev = false;
	Object.defineProperty(globalThis, 'developer_mode', {
		get() { return __dev; },
		set(value) {
			const v = !!value;
			if (v === __dev) return;
			__dev = v;
			try {
				window.dispatchEvent(new CustomEvent('developer-mode-changed', { detail: __dev }));
			} catch (e) { /* ignore */ }
		},
		configurable: true,
		enumerable: true,
	});
})();

// Platform-neutral foundations load before the legacy browser runtime. They use
// no DOM APIs and can also be required directly by Node-based authorities/tests.
import './config/FeatureFlags.js';
import './simulation/RandomService.js';
import './simulation/SharedWorldContent.js';
import './game/roomTemplates.js';
import './simulation/SharedRoomInteriorSystem.js';
import './simulation/SharedWorldMutationSystem.js';
import './simulation/SharedEnemyContent.js';
import './simulation/SharedEnemyScalingSystem.js';
import './simulation/SharedEnemyBodySystem.js';
import './simulation/SharedCombatContent.js';
import './simulation/SharedMoveContent.js';
import './simulation/SharedEnemyAISystem.js';
import './simulation/SharedRivalSystem.js';
import './simulation/SharedEnemyAttackSystem.js';
import './simulation/SharedEnemyBehaviorSystem.js';
import './simulation/SharedBossIntroSystem.js';
import './simulation/SharedEnemyDropSystem.js';
import './simulation/SharedEncounterSystem.js';
import './simulation/SharedItemDefinitions.js';
import './simulation/SharedItemContent.js';
import './simulation/SharedEliteSystem.js';
import './simulation/SharedItemEffectSystem.js';
import './simulation/SharedEventItemSystem.js';
import './simulation/SharedDamageSystem.js';
import './simulation/SharedPlayerDamageSystem.js';
import './simulation/SharedPotionSystem.js';
import './simulation/SharedHazardSystem.js';
import './simulation/SharedHitResolutionSystem.js';
import './simulation/SharedStatusSystem.js';
import './simulation/SharedProjectileSystem.js';
import './simulation/SharedProgressionSystem.js';
import './simulation/SharedForgeSystem.js';
import './simulation/SharedInventorySystem.js';
import './simulation/SharedAcquisitionSystem.js';
import './simulation/SharedChestSystem.js';
import './simulation/SharedAllySystem.js';
import './simulation/SharedShopSystem.js';
import './simulation/SharedEndlessIntermissionSystem.js';
import './simulation/LoopContentSystem.js';
import './simulation/SharedEndgameSystem.js';
import './simulation/SharedChaosSystem.js';
import './simulation/SharedSpecialRoomSystem.js';
import './simulation/SharedRoomLifecycleSystem.js';
import './simulation/SharedRunServiceSystem.js';
import './simulation/GameState.js';
import './simulation/GameSimulation.js';
import './simulation/FixedTickRunner.js';
import './simulation/DeterministicFloorGenerator.js';
import './simulation/CampaignMovementRules.js';
import './simulation/SharedDashSystem.js';
import './simulation/SharedBeamPathSystem.js';
import './simulation/SharedMirrorCombatSystem.js';
import './simulation/SharedMoveEffectSystem.js';
import './simulation/NetworkCombatSystem.js';
import './simulation/CampaignSimulation.js';
import './story/campaigns.js';
import './multiplayer/NetworkTransport.js';
import './multiplayer/OfflineTransport.js';
import './multiplayer/OfflineGameSession.js';
import './vendor/fflate-sync.js';
import './protocol/WireCodec.js';
import './multiplayer/LocalLoopbackTransport.js';
import './protocol/ProtocolV1.js';
import './multiplayer/LocalMultiplayerSession.js';
import './multiplayer/CloudflareWebSocketTransport.js';
import './multiplayer/BrowserMultiplayerSession.js';
import './multiplayer/MultiplayerInviteLink.js';
import './rendering/NetworkGameView.js';

import './core/game-core.js';
import './core/math-utils.js';
import './core/sfx.js';
import './core/music.js';
import './ui/input.js';
import './core/status.js';
import './ui/item-picker.js';
import './ui/notifications.js';
import './ui/unlock-banner.js';
import './ui/panels.js';
import './ui/tutorial-controller.js';
import './core/game-state.js';
import './game/rooms.js';
import './game/enemies.js';
import './game/player.js';
import './game/specialRooms.js';
import './game/projectile-types.js';
import './game/combat.js';
import './game/allies.js';
import './story/cutscene-manager.js';
import './core/update.js';
import './game/world.js';
import './game/hud.js';
import './draw/viewport.js';
import './draw/image-assets.js';
import './draw/environment.js';
import './draw/lighting.js';
import './draw/props.js';
import './draw/atlas.js';
import './draw/character-sheets.js';
import './draw/entities.js';
import './draw/hud.js';
import './draw/three-loader.js';
import './core/canvas-recovery.js';
import './ui/sprite-editor.js';
import './ui/custom-sprite-editor.js';
import './ui/move-preview.js';
import './ui/controller.js';
import './core/save-store.js';
import './ui/lazy-panels.js';
import './core/perf.js';
