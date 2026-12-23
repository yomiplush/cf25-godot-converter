extends SceneTree

## Runs the generated project for a few frames and dumps the state of every
## bundled event runtime. Deterministic: no input is synthesized, so only
## ALWAYS/START/timer-style events change state during this run.
##
## Usage:
##   godot --headless --path <project> --script res://verify_events.gd

const FRAMES := 6
var _allow_scene_switch := false
var _menu_command := -1
var _menu_mnemonic := ""


func _initialize() -> void:
	_allow_scene_switch = OS.get_cmdline_user_args().has("--allow-scene-switch")
	for argument in OS.get_cmdline_user_args():
		if argument.begins_with("--menu-command="):
			_menu_command = int(argument.substr("--menu-command=".length()))
		if argument.begins_with("--menu-mnemonic="):
			_menu_mnemonic = argument.substr("--menu-mnemonic=".length())
	var packed: Variant = load("res://main.tscn")
	if packed == null or not (packed is PackedScene):
		_finish({"errors": ["main.tscn did not load"], "runtimes": []})
		return
	var instance := (packed as PackedScene).instantiate()
	if instance == null:
		_finish({"errors": ["main.tscn did not instantiate"], "runtimes": []})
		return
	get_root().add_child(instance)
	if _allow_scene_switch:
		current_scene = instance
	_run.call_deferred(instance)


func _run(instance: Node) -> void:
	for _index in range(FRAMES):
		await process_frame
	var scene_root := instance
	var switch_error := ""
	if _allow_scene_switch:
		for _attempt in range(FRAMES):
			if current_scene != null and current_scene != instance:
				break
			await process_frame
		if current_scene == null or current_scene == instance:
			switch_error = "scene switch did not occur"
		else:
			scene_root = current_scene
			for _index in range(2):
				await process_frame
	else:
		# Exercise a Question & Answer object: press its first answer button. The
		# runtime is expected to translate that into QEQUAL/QEXACT/QFALSE triggers.
		var buttons: Array = []
		_find_buttons(instance, buttons)
		if buttons.size() > 0 and buttons[0] is BaseButton:
			(buttons[0] as BaseButton).pressed.emit()
			for _index in range(2):
				await process_frame
	var menu_error := ""
	if _menu_mnemonic != "":
		var mnemonic_root: Node = instance
		if _allow_scene_switch and current_scene != null:
			mnemonic_root = current_scene
		var menu_layer := _find_menu_layer(mnemonic_root)
		if menu_layer == null:
			menu_error = "MenuLayer with open_menu_by_mnemonic was not found"
		elif not bool(menu_layer.call("open_menu_by_mnemonic", _menu_mnemonic)):
			menu_error = "mnemonic %s did not open a menu" % _menu_mnemonic
		else:
			var visible_popup := _find_visible_popup(mnemonic_root)
			if visible_popup == null:
				menu_error = "mnemonic %s opened no visible PopupMenu" % _menu_mnemonic
			else:
				visible_popup.hide()
	if _menu_command > 0:
		# Exercise the generated MenuBar the way a user selection does: the
		# PopupMenu id_pressed signal is what the menu runtime connects to.
		var menu_root: Node = instance
		if _allow_scene_switch and current_scene != null:
			menu_root = current_scene
		var popup := _find_popup_with_item(menu_root, _menu_command)
		if popup == null:
			menu_error = "menu command %d was not found in a PopupMenu" % _menu_command
		else:
			popup.id_pressed.emit(_menu_command)
			for _index in range(2):
				await process_frame
	var result := {"errors": [], "runtimes": []}
	if switch_error != "":
		result["errors"].append(switch_error)
	if menu_error != "":
		result["errors"].append(menu_error)
	var runtimes: Array = []
	_find_runtimes(scene_root, runtimes)
	# Exercise QUITAPPLICATION like a window-close request. The event runtime
	# exposes request_quit_trigger() so the verification does not have to close
	# the SceneTree.
	for runtime in runtimes:
		if runtime.has_method("request_quit_trigger"):
			runtime.request_quit_trigger()
	for runtime in runtimes:
		if not runtime.has_method("get_debug_state"):
			result["errors"].append("EventRuntime has no get_debug_state: " + str(runtime.get_path()))
			continue
		result["runtimes"].append({
			"frame": str(runtime.get_parent().name),
			"state": runtime.get_debug_state(),
			"audio": runtime.get_audio_debug_state() if runtime.has_method("get_audio_debug_state") else {},
			"info": runtime.get_runtime_info() if runtime.has_method("get_runtime_info") else {},
		})
	# Stop the bundled audio players and release their streams before quitting;
	# a playing dummy-driver stream otherwise keeps a resource alive at exit.
	for runtime in runtimes:
		if runtime.has_method("shutdown_audio"):
			runtime.shutdown_audio()
	# Give the audio thread real time to release the stopped playbacks. Frames
	# in a headless script can advance faster than the mixer.
	await create_timer(0.1).timeout
	if is_instance_valid(scene_root) and (not is_instance_valid(instance) or scene_root != instance):
		scene_root.queue_free()
	if is_instance_valid(instance):
		instance.queue_free()
	await process_frame
	_finish(result)


func _find_runtimes(node: Node, out: Array) -> void:
	if str(node.name) == "EventRuntime":
		out.append(node)
	for child in node.get_children():
		_find_runtimes(child, out)


func _find_buttons(node: Node, out: Array) -> void:
	if node is BaseButton:
		out.append(node)
	for child in node.get_children():
		_find_buttons(child, out)


func _find_menu_layer(node: Node) -> Node:
	if node.has_method("open_menu_by_mnemonic"):
		return node
	for child in node.get_children():
		var found := _find_menu_layer(child)
		if found != null:
			return found
	return null


func _find_visible_popup(node: Node) -> PopupMenu:
	if node is PopupMenu and (node as PopupMenu).visible:
		return node as PopupMenu
	for child in node.get_children():
		var found := _find_visible_popup(child)
		if found != null:
			return found
	return null


func _find_popup_with_item(node: Node, id: int) -> PopupMenu:
	if node is PopupMenu and (node as PopupMenu).get_item_index(id) >= 0:
		return node as PopupMenu
	for child in node.get_children():
		var found := _find_popup_with_item(child, id)
		if found != null:
			return found
	return null


func _finish(result: Dictionary) -> void:
	print("EVENT_VERIFY_JSON:" + JSON.stringify(result))
	quit(0)
