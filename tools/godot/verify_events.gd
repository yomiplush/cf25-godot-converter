extends SceneTree

## Runs the generated project for a few frames and dumps the state of every
## bundled event runtime. Deterministic: no input is synthesized, so only
## ALWAYS/START/timer-style events change state during this run.
##
## Usage:
##   godot --headless --path <project> --script res://verify_events.gd

const FRAMES := 6


func _initialize() -> void:
	var packed: Variant = load("res://main.tscn")
	if packed == null or not (packed is PackedScene):
		_finish({"errors": ["main.tscn did not load"], "runtimes": []})
		return
	var instance := (packed as PackedScene).instantiate()
	if instance == null:
		_finish({"errors": ["main.tscn did not instantiate"], "runtimes": []})
		return
	get_root().add_child(instance)
	_run.call_deferred(instance)


func _run(instance: Node) -> void:
	for _index in range(FRAMES):
		await process_frame
	# Exercise a Question & Answer object: press its first answer button. The
	# runtime is expected to translate that into QEQUAL/QEXACT/QFALSE triggers.
	var buttons: Array = []
	_find_buttons(instance, buttons)
	if buttons.size() > 0 and buttons[0] is BaseButton:
		(buttons[0] as BaseButton).pressed.emit()
		for _index in range(2):
			await process_frame
	var result := {"errors": [], "runtimes": []}
	var runtimes: Array = []
	_find_runtimes(instance, runtimes)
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


func _finish(result: Dictionary) -> void:
	print("EVENT_VERIFY_JSON:" + JSON.stringify(result))
	quit(0)
