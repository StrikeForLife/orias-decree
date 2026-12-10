-- The tabletop assigns one trigger number per event in a battle.
CREATE UNIQUE INDEX one_resonance_per_battle_trigger
ON battle_events(battle_id,json_extract(request,'$.trigger'))
WHERE json_extract(request,'$.action')='resonate';
