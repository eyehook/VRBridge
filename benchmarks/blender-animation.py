"""Generate a small self-contained Blender rig for the native animation benchmark."""
import sys
import bpy

destination = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.object.armature_add(enter_editmode=True)
rig = bpy.context.object
base = rig.data.edit_bones[0]
base.name = "Base"
tip = rig.data.edit_bones.new("Tip")
tip.head = base.tail
tip.tail = (0, 0, 2)
tip.parent = base
tip.use_connect = True
bpy.ops.object.mode_set(mode='OBJECT')

bpy.ops.mesh.primitive_cube_add(location=(0, 0, 1))
body = bpy.context.object
body.name = "Body"
body.scale = (.2, .2, 1)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
body.parent = rig
body.modifiers.new("Rig", 'ARMATURE').object = rig
groups = [body.vertex_groups.new(name=name) for name in ("Base", "Tip")]
for v in body.data.vertices:
    weight = .1 + .4 * v.co.z
    groups[0].add([v.index], 1 - weight, 'REPLACE')
    groups[1].add([v.index], weight, 'REPLACE')
body.shape_key_add(name="Basis")
wide = body.shape_key_add(name="Wide")
for v in wide.data:
    v.co.x *= 1.35
for frame, value in [(1, 0), (13, 1), (25, 0)]:
    wide.value = value
    wide.keyframe_insert("value", frame=frame)

bpy.context.scene.frame_end = 25
bone = rig.pose.bones["Tip"]
bone.rotation_mode = 'XYZ'
for name, direction in [("LeanLeft", 1), ("LeanRight", -1)]:
    rig.animation_data_create().action = None
    for frame, angle in [(1, 0), (13, direction * .5), (25, 0)]:
        bone.rotation_euler.z = angle
        bone.keyframe_insert("rotation_euler", frame=frame)
    action = rig.animation_data.action
    action.name = name
    action.use_fake_user = True
    track = rig.animation_data.nla_tracks.new()
    track.name = name
    track.strips.new(name, 1, action)
    track.mute = True
bpy.ops.export_scene.gltf(filepath=destination, export_format='GLB', export_animation_mode='ACTIONS')
