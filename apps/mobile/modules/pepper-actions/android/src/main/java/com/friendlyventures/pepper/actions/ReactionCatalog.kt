package com.friendlyventures.pepper.actions

import org.json.JSONArray

internal class ReactionCatalog(json: String, supported: (String) -> Boolean) {
  private val keywords = linkedMapOf<String, String>()
  val groups = linkedMapOf<String, List<String>>()

  init {
    val catalog = JSONArray(json)
    for (i in 0 until catalog.length()) {
      val group = catalog.getJSONObject(i)
      val emoji = group.getJSONArray("emoji")
      val names = group.getJSONArray("keywords")
      val items = buildList {
        for (j in 0 until emoji.length()) {
          val glyph = emoji.getString(j)
          if (!supported(glyph)) continue
          add(glyph)
          keywords[glyph] = names.getString(j)
        }
      }
      if (items.isNotEmpty()) groups[group.getString("name")] = items
    }
  }

  // Null means browse the last category. An empty result means no matches.
  fun search(input: String, quick: List<String>): List<String>? {
    val raw = input.trim().trim(':').trim().lowercase().replace("\uFE0F", "")
    val query = if (raw == "-1") raw else raw.replace(Regex("[\\s_-]+"), " ").trim()
    if (query.isEmpty()) return null
    val tokens = query.split(' ').distinct()
    val matches = Array(5) { mutableListOf<String>() }
    for ((glyph, words) in keywords) {
      val rank = when {
        glyph.replace("\uFE0F", "") == query -> 0
        words == query -> 1
        !tokens.all(words::contains) -> continue
        glyph in quick -> 2
        " $query " in " $words " -> 3
        else -> 4
      }
      matches[rank].add(glyph)
    }
    return matches.flatMap { it }
  }
}
