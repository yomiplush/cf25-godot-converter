extends SceneTree

## Dumps what Godot actually loaded so the Node side can compare it with the IR.
## Read-only: it never edits the generated project.
##
## Usage:
##   godot --headless --path <project> --script res://verify.gd
##   godot --headless --path <project> --script res://verify.gd -- --manifest=res://foo.json

const DEFAULT_MANIFEST := "res://verify-manifest.json"


func _initialize() -> void:
	var manifest_path := DEFAULT_MANIFEST
	for argument in OS.get_cmdline_user_args():
		if argument.begins_with("--manifest="):
			manifest_path = argument.substr("--manifest=".length())

	var manifest_text := FileAccess.get_file_as_string(manifest_path)
	if manifest_text.is_empty():
		_finish({"errors": ["manifest unreadable: " + manifest_path]}, 2)
		return

	var parsed: Variant = JSON.parse_string(manifest_text)
	if typeof(parsed) != TYPE_DICTIONARY:
		_finish({"errors": ["manifest is not a JSON object"]}, 2)
		return
	var manifest: Dictionary = parsed

	var result := {"scenes": {}, "textures": {}, "audio": {}, "errors": []}

	for scene_path in manifest.get("scenes", []):
		if typeof(scene_path) != TYPE_STRING:
			result["errors"].append("scene path is not a string")
			continue
		var resource: Variant = load(scene_path)
		if resource == null or not (resource is PackedScene):
			result["errors"].append("scene did not load: " + str(scene_path))
			continue
		var instance: Node = (resource as PackedScene).instantiate()
		if instance == null:
			result["errors"].append("scene did not instantiate: " + str(scene_path))
			continue
		get_root().add_child(instance)
		# MenuLayer builds its PopupMenu items in _ready, which has not run yet
		# during this synchronous SceneTree initialization. Ask it to build now
		# so the menu contents can be compared without advancing the runtime.
		_prepare_menus(instance)
		var dump: Array = []
		_dump(instance, "", dump)
		result["scenes"][scene_path] = dump
		instance.queue_free()

	var sample_points: Array = manifest.get("samplePoints", [])
	for texture_path in manifest.get("textures", []):
		if typeof(texture_path) != TYPE_STRING:
			continue
		var texture: Variant = load(texture_path)
		if texture == null or not (texture is Texture2D):
			result["errors"].append("texture did not load: " + str(texture_path))
			continue
		var image: Image = (texture as Texture2D).get_image()
		if image == null:
			result["errors"].append("texture has no image: " + str(texture_path))
			continue
		var samples: Array = []
		for point in sample_points:
			var x := int(point[0])
			var y := int(point[1])
			if x < 0 or y < 0 or x >= image.get_width() or y >= image.get_height():
				continue
			var pixel := image.get_pixel(x, y)
			samples.append([
				x,
				y,
				int(round(pixel.r * 255.0)),
				int(round(pixel.g * 255.0)),
				int(round(pixel.b * 255.0)),
				int(round(pixel.a * 255.0)),
			])
		result["textures"][texture_path] = {
			"width": image.get_width(),
			"height": image.get_height(),
			"samples": samples,
		}

	for audio_path in manifest.get("audio", []):
		if typeof(audio_path) != TYPE_STRING:
			continue
		var stream: Variant = load(audio_path)
		if stream == null or not (stream is AudioStream):
			result["errors"].append("audio did not load as AudioStream: " + str(audio_path))
			continue
		result["audio"][audio_path] = {
			"class": (stream as AudioStream).get_class(),
			"length": _round((stream as AudioStream).get_length()),
		}

	_finish(result, 0)


func _prepare_menus(node: Node) -> void:
	if node.has_method("build_menu"):
		node.call("build_menu")
	for child in node.get_children():
		_prepare_menus(child)


func _dump(node: Node, prefix: String, out: Array) -> void:
	var node_path := str(node.name) if prefix == "" else prefix + "/" + str(node.name)
	var entry := {
		"path": node_path,
		"class": node.get_class(),
		"sibling": node.get_index(),
		"visible": (node as CanvasItem).visible if node is CanvasItem else true,
	}
	if node is Node2D:
		var position := (node as Node2D).position
		entry["position"] = [_round(position.x), _round(position.y)]
	if node is Sprite2D:
		var sprite := node as Sprite2D
		entry["offset"] = [_round(sprite.offset.x), _round(sprite.offset.y)]
		entry["centered"] = sprite.centered
		entry["texture"] = sprite.texture.resource_path if sprite.texture != null else ""
	if node is AnimatedSprite2D:
		var animated := node as AnimatedSprite2D
		entry["offset"] = [_round(animated.offset.x), _round(animated.offset.y)]
		entry["centered"] = animated.centered
		entry["spriteFrames"] = _dump_sprite_frames(animated)
	if node is Marker2D:
		var marker := node as Marker2D
		entry["markerPosition"] = [_round(marker.position.x), _round(marker.position.y)]
	if node is Control:
		var control := node as Control
		entry["offsetRight"] = _round(control.offset_right)
		entry["offsetBottom"] = _round(control.offset_bottom)
	if node is Label:
		entry["label"] = _dump_label(node as Label)
	if node is Button:
		entry["buttonText"] = (node as Button).text
	if node is ColorRect:
		var rect_color := (node as ColorRect).color
		entry["color"] = [
			_round(rect_color.r),
			_round(rect_color.g),
			_round(rect_color.b),
			_round(rect_color.a),
		]
	if node is MenuBar:
		entry["menuBar"] = _dump_menu_bar(node as MenuBar)
	out.append(entry)
	for child in node.get_children():
		_dump(child, node_path, out)


func _dump_label(label: Label) -> Dictionary:
	var font := label.get_theme_font("font")
	var font_color := label.get_theme_color("font_color")
	var info := {
		"text": label.text,
		"fontSize": label.get_theme_font_size("font_size"),
		"horizontalAlignment": int(label.horizontal_alignment),
		"verticalAlignment": int(label.vertical_alignment),
		"color": [
			_round(font_color.r * 255.0),
			_round(font_color.g * 255.0),
			_round(font_color.b * 255.0),
		],
		"fontClass": font.get_class() if font != null else "",
	}
	if font is SystemFont:
		var system_font := font as SystemFont
		info["fontNames"] = Array(system_font.font_names)
		info["fontItalic"] = system_font.font_italic
		info["fontWeight"] = system_font.font_weight
	return info


func _dump_menu_bar(bar: MenuBar) -> Dictionary:
	var menus: Array = []
	for index in range(bar.get_menu_count()):
		var popup := bar.get_menu_popup(index)
		if popup == null:
			continue
		menus.append({
			"title": bar.get_menu_title(index),
			"disabled": bar.is_menu_disabled(index),
			"items": _dump_popup_menu(popup),
		})
	var mnemonic_keys: Array = []
	var menu_layer := bar.get_parent()
	if menu_layer != null and menu_layer.has_method("get_mnemonic_map"):
		var mnemonic_map: Dictionary = menu_layer.call("get_mnemonic_map")
		for key in mnemonic_map.keys():
			mnemonic_keys.append(str(key))
	return {
		"menus": menus,
		"mnemonics": mnemonic_keys,
	}


func _dump_popup_menu(popup: PopupMenu) -> Array:
	var items: Array = []
	for index in range(popup.item_count):
		var item := {
			"text": popup.get_item_text(index),
			"id": popup.get_item_id(index),
			"checked": popup.is_item_checked(index),
			"disabled": popup.is_item_disabled(index),
			"separator": popup.is_item_separator(index),
			"accelerator": popup.get_item_accelerator(index),
			"icon": popup.get_item_icon(index) != null,
		}
		var submenu_name := popup.get_item_submenu(index)
		if submenu_name != "":
			item["submenu"] = submenu_name
			var submenu := popup.get_node_or_null(submenu_name)
			if submenu is PopupMenu:
				item["children"] = _dump_popup_menu(submenu as PopupMenu)
		items.append(item)
	return items


func _dump_sprite_frames(animated: AnimatedSprite2D) -> Dictionary:
	var animations: Array = []
	if animated.sprite_frames != null:
		for name in animated.sprite_frames.get_animation_names():
			var textures: Array = []
			for index in range(animated.sprite_frames.get_frame_count(name)):
				var texture := animated.sprite_frames.get_frame_texture(name, index)
				textures.append(texture.resource_path if texture != null else "")
			animations.append({
				"name": str(name),
				"frameCount": animated.sprite_frames.get_frame_count(name),
				"speed": snappedf(animated.sprite_frames.get_animation_speed(name), 0.001),
				"loop": animated.sprite_frames.get_animation_loop(name),
				"textures": textures,
			})
	return {
		"animation": str(animated.animation),
		"frame": animated.frame,
		"animations": animations,
	}


func _round(value: float) -> float:
	return snappedf(value, 0.001)


func _finish(result: Dictionary, code: int) -> void:
	print("VERIFY_JSON:" + JSON.stringify(result))
	quit(code)
